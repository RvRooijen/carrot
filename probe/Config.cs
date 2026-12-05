using System.Text.Json;

namespace Ide.Probe;

// What to capture, written by the IDE next to the rewritten build (IDE_PROBE_CONFIG). Every traced method has
// an id; the rewritten code passes it to Hooks.Enter.
public sealed class Config
{
    public string Project { get; init; } = "";
    public Dictionary<int, MethodConfig> Methods { get; init; } = new();

    public static Config FromEnvironment()
    {
        var path = Environment.GetEnvironmentVariable("IDE_PROBE_CONFIG");
        var config = path != null && File.Exists(path) ? Parse(File.ReadAllText(path)) : new Config();
        return new Config
        {
            Project = Environment.GetEnvironmentVariable("IDE_PROBE_PROJECT") ?? config.Project,
            Methods = config.Methods,
        };
    }

    public static Config Parse(string json)
    {
        using var document = JsonDocument.Parse(json);
        var root = document.RootElement;
        var methods = new Dictionary<int, MethodConfig>();
        if (root.TryGetProperty("methods", out var list))
        {
            foreach (var m in list.EnumerateArray())
            {
                var method = MethodConfig.Parse(m);
                methods[method.Id] = method;
            }
        }
        return new Config
        {
            Project = root.TryGetProperty("project", out var project) ? project.GetString() ?? "" : "",
            Methods = methods,
        };
    }
}

public enum Capture { All, None, Count, Names }

public sealed class MethodConfig
{
    public int Id { get; init; }
    public string Type { get; init; } = "";
    public string Member { get; init; } = "";
    // Names of the parameters in order, as the rewritten code passes them.
    public string[] Parameters { get; init; } = [];
    // False: only there so `within` filters know the call is going on; it sends nothing itself.
    public bool Emit { get; init; } = true;
    public Capture Args { get; init; } = Capture.All;
    public HashSet<string> ArgNames { get; init; } = new();
    // "value", "count" or "none".
    public string Result { get; init; } = "value";
    public string[] Self { get; init; } = [];
    public string[] Statics { get; init; } = [];
    public int MaxString { get; init; } = 2000;
    public int MaxItems { get; init; } = 50;
    // 0: no limit.
    public int PerSecond { get; init; }

    public static MethodConfig Parse(JsonElement e)
    {
        var args = Capture.All;
        var names = new HashSet<string>();
        if (e.TryGetProperty("args", out var a))
        {
            if (a.ValueKind == JsonValueKind.Array)
            {
                args = Capture.Names;
                foreach (var n in a.EnumerateArray())
                    names.Add(n.GetString() ?? "");
            }
            else
            {
                args = a.GetString() switch { "none" => Capture.None, "count" => Capture.Count, _ => Capture.All };
            }
        }

        return new MethodConfig
        {
            Id = e.GetProperty("id").GetInt32(),
            Type = Str(e, "type") ?? "",
            Member = Str(e, "member") ?? "",
            Parameters = Strings(e, "parameters"),
            Emit = !e.TryGetProperty("emit", out var emit) || emit.GetBoolean(),
            Args = args,
            ArgNames = names,
            Result = Str(e, "result") ?? "value",
            Self = Strings(e, "self"),
            Statics = Strings(e, "statics"),
            MaxString = Int(e, "maxString") ?? 2000,
            MaxItems = Int(e, "maxItems") ?? 50,
            PerSecond = Int(e, "perSecond") ?? 0,
        };
    }

    static string? Str(JsonElement e, string name) =>
        e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    static int? Int(JsonElement e, string name) =>
        e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number ? v.GetInt32() : null;

    static string[] Strings(JsonElement e, string name) =>
        e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Array
            ? v.EnumerateArray().Select(x => x.GetString() ?? "").ToArray()
            : [];
}
