using System.Text.Json;
using System.Text.RegularExpressions;
using Ide.Server.Probes;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis;

namespace Ide.Server.Views;

// What a view asked for, recorded when it called ready(): the methods it traces and the `within` filters of its
// logs, exceptions and HTTP. That is what gets rewritten for the next run, and what Roslyn checks against the code.
public sealed record ViewManifest(string Type, IReadOnlyList<ViewTrace> Traces, IReadOnlyList<string> Within);
public sealed record ViewTrace(string Type, string Member, JsonElement? Options);

// A view as the canvas gets it. Missing: what it traces or filters on that is no longer in the code.
// Recorded: it has been loaded since it was made or changed, so its traces are known.
public sealed record ViewInfo(string Type, string Name, string? Project, string Html, bool Recorded, IReadOnlyList<string> Traces, IReadOnlyList<string> Missing);

// The views of the solution, in .ide/views next to it, meant to be committed: per class <Type>.html (the view) and
// <Type>.json (what it asked for).
public sealed class ViewStore(WorkspaceState workspace)
{
    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web) { WriteIndented = true };

    public string? Folder => workspace.Folder is { } folder ? Path.Combine(folder, ".ide", "views") : null;

    public bool Any() => Folder is { } folder && Directory.Exists(folder) && Directory.EnumerateFiles(folder, "*.html").Any();

    public async Task<IReadOnlyList<ViewInfo>> ListAsync(CancellationToken cancellationToken)
    {
        if (Folder is not { } folder || !Directory.Exists(folder))
            return [];
        var views = new List<ViewInfo>();
        foreach (var html in Directory.EnumerateFiles(folder, "*.html").Order())
            views.Add(await DescribeAsync(Path.GetFileNameWithoutExtension(html), cancellationToken));
        return views;
    }

    public async Task<ViewInfo> DescribeAsync(string type, CancellationToken cancellationToken)
    {
        var html = await File.ReadAllTextAsync(HtmlPath(type), cancellationToken);
        var manifest = ReadManifest(type);
        var solution = workspace.Solution;
        var found = solution == null ? null : await Symbols.FindTypeAsync(solution, type, cancellationToken);

        var missing = new List<string>();
        if (found == null)
            missing.Add(type);
        if (solution != null && manifest != null)
        {
            foreach (var trace in manifest.Traces)
            {
                if (!await Symbols.HasMethodAsync(solution, trace.Type, trace.Member, cancellationToken))
                    missing.Add($"{trace.Type}.{trace.Member}");
            }
            foreach (var within in manifest.Within)
            {
                if (await Symbols.ResolveWithinAsync(solution, within, cancellationToken) == null)
                    missing.Add(within);
            }
        }

        return new ViewInfo(
            type,
            ShortName(type),
            found?.Project.Name,
            html,
            manifest != null,
            manifest?.Traces.Select(t => $"{t.Type}.{t.Member}").Distinct().ToList() ?? [],
            missing.Distinct().ToList());
    }

    public string HtmlPath(string type) => Path.Combine(Folder ?? throw new InvalidOperationException("No solution open"), Safe(type) + ".html");

    string ManifestPath(string type) => Path.Combine(Folder!, Safe(type) + ".json");

    public bool Exists(string type) => Folder != null && File.Exists(HtmlPath(type));

    public async Task WriteHtmlAsync(string type, string html, CancellationToken cancellationToken)
    {
        Directory.CreateDirectory(Folder ?? throw new InvalidOperationException("No solution open"));
        await File.WriteAllTextAsync(HtmlPath(type), html, cancellationToken);
        // Made or changed: what it asks for is known again once it has loaded.
        File.Delete(ManifestPath(type));
    }

    public ViewManifest? ReadManifest(string type)
    {
        var path = Folder == null ? null : ManifestPath(type);
        if (path == null || !File.Exists(path))
            return null;
        try
        {
            return JsonSerializer.Deserialize<ViewManifest>(File.ReadAllText(path), Json);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    public async Task WriteManifestAsync(ViewManifest manifest, CancellationToken cancellationToken)
    {
        if (!Exists(manifest.Type))
            throw new InvalidOperationException($"There is no view of {manifest.Type}");
        await File.WriteAllTextAsync(ManifestPath(manifest.Type), JsonSerializer.Serialize(manifest, Json), cancellationToken);
    }

    public void Delete(string type)
    {
        File.Delete(HtmlPath(type));
        File.Delete(ManifestPath(type));
    }

    public IReadOnlyList<ViewManifest> Manifests() =>
        Folder is { } folder && Directory.Exists(folder)
            ? Directory.EnumerateFiles(folder, "*.html").Select(f => ReadManifest(Path.GetFileNameWithoutExtension(f))).OfType<ViewManifest>().ToList()
            : [];

    // After a rename in the IDE: the views follow, like the rest of the code. A type's full name is replaced in the
    // strings of every view (and the view of the type itself gets its new name); a method's name only where a view
    // traces it and no other type it traces has a member by that name, so it is clear which one is meant.
    public void Renamed(string oldType, string? oldMember, string newName)
    {
        if (Folder is not { } folder || !Directory.Exists(folder))
            return;

        foreach (var htmlPath in Directory.EnumerateFiles(folder, "*.html").ToList())
        {
            var type = Path.GetFileNameWithoutExtension(htmlPath);
            var manifest = ReadManifest(type);
            var html = File.ReadAllText(htmlPath);
            var newType = type;

            if (oldMember == null)
            {
                var renamedType = ReplaceLastSegment(oldType, newName);
                html = ReplaceTypeName(html, oldType, renamedType);
                if (manifest != null)
                {
                    manifest = new ViewManifest(
                        SameType(manifest.Type, oldType) ? renamedType : manifest.Type,
                        manifest.Traces.Select(t => SameType(t.Type, oldType) ? t with { Type = renamedType } : t).ToList(),
                        manifest.Within.Select(w => ReplaceTypeName($"\"{w}\"", oldType, renamedType).Trim('"')).ToList());
                }
                if (SameType(type, oldType))
                    newType = renamedType;
            }
            else
            {
                if (manifest == null || !manifest.Traces.Any(t => SameType(t.Type, oldType) && t.Member == oldMember)
                    && !manifest.Within.Any(w => SameType(w, $"{oldType}.{oldMember}")))
                    continue;
                var ambiguous = manifest.Traces.Any(t => !SameType(t.Type, oldType) && t.Member == oldMember);
                if (!ambiguous)
                    html = Regex.Replace(html, $@"(member\s*:\s*['""`]){Regex.Escape(oldMember)}(['""`])", m => m.Groups[1].Value + newName + m.Groups[2].Value);
                foreach (var spelling in Spellings(oldType))
                    html = html.Replace($"\"{spelling}.{oldMember}\"", $"\"{spelling}.{newName}\"").Replace($"'{spelling}.{oldMember}'", $"'{spelling}.{newName}'");
                manifest = manifest with
                {
                    Traces = manifest.Traces.Select(t => SameType(t.Type, oldType) && t.Member == oldMember ? t with { Member = newName } : t).ToList(),
                    Within = manifest.Within.Select(w => SameType(w, $"{oldType}.{oldMember}") ? $"{oldType}.{newName}" : w).ToList(),
                };
            }

            if (newType != type)
            {
                File.Delete(htmlPath);
                File.Delete(ManifestPath(type));
            }
            File.WriteAllText(HtmlPath(newType), html);
            if (manifest != null)
                File.WriteAllText(ManifestPath(newType), JsonSerializer.Serialize(manifest, Json));
        }
    }

    // Outer+Inner as the runtime writes it, Outer.Inner as people do.
    static IEnumerable<string> Spellings(string type) => new[] { type, type.Replace('+', '.') }.Distinct();

    static bool SameType(string a, string b) => Normal(a) == Normal(b);

    public static string Normal(string name) => name.Replace('+', '.').Replace('/', '.');

    static string ReplaceTypeName(string text, string oldType, string newType)
    {
        foreach (var spelling in Spellings(oldType))
        {
            var replacement = spelling.Contains('+') ? newType : newType.Replace('+', '.');
            text = Regex.Replace(text, $@"(['""`]){Regex.Escape(spelling)}(?=['""`.+])", m => m.Groups[1].Value + replacement);
        }
        return text;
    }

    static string ReplaceLastSegment(string type, string newName)
    {
        var cut = Math.Max(type.LastIndexOf('.'), type.LastIndexOf('+'));
        return cut < 0 ? newName : type[..(cut + 1)] + newName;
    }

    static string ShortName(string type)
    {
        var cut = Math.Max(type.LastIndexOf('.'), type.LastIndexOf('+'));
        return cut < 0 ? type : type[(cut + 1)..];
    }

    static string Safe(string type) => string.Concat(type.Select(c => Path.GetInvalidFileNameChars().Contains(c) ? '_' : c));
}
