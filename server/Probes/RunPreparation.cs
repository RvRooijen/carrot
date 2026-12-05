using System.Text.Json;
using Ide.Server.Views;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis;

namespace Ide.Server.Probes;

// A method the views get events of, by the id in those events.
public sealed record ProbeMethod(int Id, string Type, string Member, string Project, bool Emit);

// How the app starts a project so the views see it: its build, copied to .ide/run/<project> with the traced
// methods rewritten, started with Ide.Probe as startup hook. Active false: no views, start it as always.
public sealed record RunPreparation(
    bool Active,
    string? Message,
    string? Dll,
    string? StartupHook,
    string? Config,
    IReadOnlyList<ProbeMethod> Methods,
    IReadOnlyList<string> Warnings);

public sealed class RunPreparer(WorkspaceState workspace, ViewStore views)
{
    public async Task<RunPreparation> PrepareAsync(string projectPath, CancellationToken cancellationToken)
    {
        if (!views.Any())
            return Inactive(null);
        if (workspace.Solution is not { } solution || workspace.Folder is not { } folder)
            return Inactive("No solution open");
        var project = solution.Projects.FirstOrDefault(p => string.Equals(p.FilePath, projectPath, StringComparison.OrdinalIgnoreCase));
        if (project?.OutputFilePath is not { } output)
            return Inactive($"{Path.GetFileName(projectPath)} is not a project of the solution");
        var outputDirectory = Path.GetDirectoryName(output)!;
        if (!File.Exists(output))
            return Inactive($"{Path.GetFileName(output)} is not built");

        var warnings = new List<string>();
        var requests = await RequestsAsync(solution, warnings, cancellationToken);

        // The project and what it references end up in its output folder; each traced type is in one of them.
        var closure = Closure(solution, project);
        var shadow = Path.Combine(folder, ".ide", "run", project.Name);
        var byAssembly = requests
            .Where(r => closure.Contains(r.Project.Id))
            .GroupBy(r => Path.Combine(outputDirectory, Path.GetFileName(r.Project.OutputFilePath!)))
            .ToDictionary(g => g.Key, g => g.ToList(), StringComparer.OrdinalIgnoreCase);

        Copy(outputDirectory, shadow, byAssembly.Keys);
        File.WriteAllText(Path.Combine(folder, ".ide", "run", ".gitignore"), "*\n");

        var nextId = 0;
        var methods = new List<(InstrumentedMethod Method, string Project)>();
        foreach (var (assembly, list) in byAssembly)
        {
            var target = Path.Combine(shadow, Path.GetRelativePath(outputDirectory, assembly));
            if (!File.Exists(assembly))
            {
                warnings.Add($"{Path.GetFileName(assembly)} is not in the build output");
                continue;
            }
            File.Delete(target);
            var result = Instrumenter.Rewrite(assembly, target, list.Select(r => r.Request).ToList(), () => ++nextId);
            warnings.AddRange(result.Skipped);
            methods.AddRange(result.Methods.Select(m => (m, list[0].Project.Name)));
        }

        var probe = typeof(Ide.Probe.Hooks).Assembly.Location;
        var startupHook = Path.Combine(shadow, Path.GetFileName(probe));
        File.Copy(probe, startupHook, overwrite: true);

        var config = Path.Combine(shadow, "ide-probes.json");
        await File.WriteAllTextAsync(config, ConfigJson(project.Name, methods.Select(m => m.Method)), cancellationToken);

        return new RunPreparation(
            true,
            null,
            Path.Combine(shadow, Path.GetFileName(output)),
            startupHook,
            config,
            methods.Select(m => new ProbeMethod(m.Method.Id, m.Method.Type, m.Method.Member, m.Project, m.Method.Emit)).ToList(),
            warnings);
    }

    static RunPreparation Inactive(string? message) => new(false, message, null, null, null, [], []);

    sealed record Located(Project Project, TraceRequest Request);

    // Every view's traces and `within` filters, per method: one wrapper, with what all of them want.
    async Task<List<Located>> RequestsAsync(Solution solution, List<string> warnings, CancellationToken cancellationToken)
    {
        var merged = new Dictionary<(string Type, string? Member), (Project Project, TraceOptions Options, bool Emit)>();

        void Add(Symbols.FoundType found, string? member, TraceOptions options, bool emit)
        {
            var key = (found.MetadataName, member);
            merged[key] = merged.TryGetValue(key, out var existing)
                ? (found.Project, Merge(existing.Options, options), existing.Emit || emit)
                : (found.Project, options, emit);
        }

        foreach (var manifest in views.Manifests())
        {
            foreach (var trace in manifest.Traces)
            {
                if (await Symbols.FindTypeAsync(solution, trace.Type, cancellationToken) is { } found)
                    Add(found, trace.Member, Options(trace.Options), true);
                else
                    warnings.Add($"{trace.Type}: not in the solution");
            }
            foreach (var within in manifest.Within)
            {
                if (await Symbols.ResolveWithinAsync(solution, within, cancellationToken) is var (type, member))
                    Add(type, member, new TraceOptions(Args: "none", Result: "none"), false);
                else
                    warnings.Add($"{within}: not in the solution");
            }
        }

        // A method traced by name is not wrapped again for a `within` on its whole type.
        return merged
            .OrderBy(e => e.Key.Member == null)
            .Select(e => new Located(e.Value.Project, new TraceRequest(e.Key.Type, e.Key.Member, e.Value.Options, e.Value.Emit)))
            .ToList();
    }

    public static TraceOptions Options(JsonElement? json)
    {
        if (json is not { ValueKind: JsonValueKind.Object } o)
            return new TraceOptions();

        object? args = null;
        if (o.TryGetProperty("args", out var a))
            args = a.ValueKind == JsonValueKind.Array ? a.EnumerateArray().Select(x => x.GetString() ?? "").ToList() : a.GetString();

        return new TraceOptions(
            args,
            o.TryGetProperty("result", out var r) ? r.GetString() : null,
            Strings(o, "self"),
            Strings(o, "statics"),
            Int(o, "maxString"),
            Int(o, "maxItems"),
            Int(o, "perSecond"));
    }

    static IReadOnlyList<string>? Strings(JsonElement o, string name) =>
        o.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Array ? v.EnumerateArray().Select(x => x.GetString() ?? "").ToList() : null;

    static int? Int(JsonElement o, string name) =>
        o.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number ? v.GetInt32() : null;

    // Two views on one method: each gets at least what it asked for.
    public static TraceOptions Merge(TraceOptions a, TraceOptions b)
    {
        static int Rank(object? args) => args switch { null or "all" => 3, IReadOnlyList<string> => 2, "count" => 1, _ => 0 };
        object? args = Rank(a.Args) >= Rank(b.Args) ? a.Args : b.Args;
        if (a.Args is IReadOnlyList<string> la && b.Args is IReadOnlyList<string> lb)
            args = la.Union(lb).ToList();

        static int ResultRank(string? result) => result switch { null or "value" => 2, "count" => 1, _ => 0 };
        return new TraceOptions(
            args,
            ResultRank(a.Result) >= ResultRank(b.Result) ? a.Result : b.Result,
            Union(a.Self, b.Self),
            Union(a.Statics, b.Statics),
            Max(a.MaxString, b.MaxString),
            Max(a.MaxItems, b.MaxItems),
            a.PerSecond is > 0 && b.PerSecond is > 0 ? Math.Max(a.PerSecond.Value, b.PerSecond.Value) : null);
    }

    static IReadOnlyList<string>? Union(IReadOnlyList<string>? a, IReadOnlyList<string>? b) =>
        a == null ? b : b == null ? a : a.Union(b).ToList();

    static int? Max(int? a, int? b) => a == null ? b : b == null ? a : Math.Max(a.Value, b.Value);

    static HashSet<ProjectId> Closure(Solution solution, Project project)
    {
        var seen = new HashSet<ProjectId>();
        var pending = new Stack<ProjectId>([project.Id]);
        while (pending.TryPop(out var id))
        {
            if (!seen.Add(id) || solution.GetProject(id) is not { } p)
                continue;
            foreach (var reference in p.ProjectReferences)
                pending.Push(reference.ProjectId);
        }
        return seen;
    }

    // The build output as it is, into the copy: files that did not change since the last run are left; the
    // assemblies to rewrite are written by the instrumenter; what is gone from the build goes from the copy.
    static void Copy(string from, string to, IEnumerable<string> rewritten)
    {
        var skip = rewritten.ToHashSet(StringComparer.OrdinalIgnoreCase);
        Directory.CreateDirectory(to);
        var kept = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var source in Directory.EnumerateFiles(from, "*", SearchOption.AllDirectories))
        {
            var relative = Path.GetRelativePath(from, source);
            var target = Path.Combine(to, relative);
            kept.Add(target);
            if (skip.Contains(source))
                continue;
            var info = new FileInfo(source);
            var existing = new FileInfo(target);
            if (existing.Exists && existing.Length == info.Length && existing.LastWriteTimeUtc == info.LastWriteTimeUtc)
                continue;
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            File.Copy(source, target, overwrite: true);
            File.SetLastWriteTimeUtc(target, info.LastWriteTimeUtc);
        }
        foreach (var stale in Directory.EnumerateFiles(to, "*", SearchOption.AllDirectories))
        {
            var name = Path.GetFileName(stale);
            if (!kept.Contains(stale) && name != "ide-probes.json" && name != "Ide.Probe.dll")
                File.Delete(stale);
        }
    }

    static string ConfigJson(string project, IEnumerable<InstrumentedMethod> methods) =>
        JsonSerializer.Serialize(new
        {
            project,
            methods = methods.Select(m => new
            {
                id = m.Id,
                type = m.Type,
                member = m.Member,
                parameters = m.Parameters,
                emit = m.Emit,
                args = m.Options.Args ?? "all",
                result = m.Options.Result ?? "value",
                self = m.Options.Self ?? [],
                statics = m.Options.Statics ?? [],
                maxString = m.Options.MaxString ?? 2000,
                maxItems = m.Options.MaxItems ?? 50,
                perSecond = m.Options.PerSecond ?? 0,
            }),
        }, ViewStore.Json);
}
