using System.Net.Http.Json;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using Ide.Server.Rpc;
using Ide.Server.Workspace;

namespace Ide.Server.Packages;

// The NuGet packages of the solution's projects. What is installed is read from the project files, what there is to
// install comes from nuget.org. Installing, removing and restoring is `dotnet`, which the app runs itself so that its
// output is in the Build panel (app/src/main/processes.ts).
public sealed partial class NuGetPackages(WorkspaceState workspace)
{
    const string Search = "https://azuresearch-usnc.nuget.org/query";
    const string Versions = "https://api.nuget.org/v3-flatcontainer";

    static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(15) };

    public IReadOnlyList<InstalledPackage> Installed()
    {
        if (workspace.Solution is not { } solution)
            return [];

        var found = new List<InstalledPackage>();
        foreach (var project in solution.Projects.Where(p => File.Exists(p.FilePath)).DistinctBy(p => p.FilePath, StringComparer.OrdinalIgnoreCase))
            found.AddRange(InProject(project.Name, project.FilePath!));
        return found.OrderBy(p => p.Id, StringComparer.OrdinalIgnoreCase).ThenBy(p => p.Project, StringComparer.OrdinalIgnoreCase).ToList();
    }

    // The PackageReferences of a project file. With central package management the version is in Directory.Packages.props.
    public static IReadOnlyList<InstalledPackage> InProject(string name, string path)
    {
        var central = CentralVersions(Path.GetDirectoryName(path)!);
        var found = new List<InstalledPackage>();
        foreach (var reference in Items(path, "PackageReference"))
        {
            var id = Value(reference, "Include") ?? Value(reference, "Update");
            if (string.IsNullOrWhiteSpace(id))
                continue;

            var own = Value(reference, "Version") ?? Value(reference, "VersionOverride");
            var version = own ?? central.GetValueOrDefault(id) ?? "";
            found.Add(new InstalledPackage(id, version, name, path, own == null && central.ContainsKey(id)));
        }
        return found;
    }

    static Dictionary<string, string> CentralVersions(string directory)
    {
        var versions = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        for (var folder = directory; folder != null; folder = Path.GetDirectoryName(folder))
        {
            var file = Path.Combine(folder, "Directory.Packages.props");
            if (!File.Exists(file))
                continue;

            foreach (var item in Items(file, "PackageVersion"))
            {
                if (Value(item, "Include") is { } id && Value(item, "Version") is { } version)
                    versions.TryAdd(id, version);
            }
            break;
        }
        return versions;
    }

    static IEnumerable<XElement> Items(string path, string name)
    {
        try
        {
            return XDocument.Load(path).Descendants().Where(e => e.Name.LocalName == name).ToList();
        }
        catch (Exception e) when (e is IOException or System.Xml.XmlException)
        {
            return [];
        }
    }

    // As an attribute or as an element inside it.
    static string? Value(XElement item, string name) =>
        item.Attribute(name)?.Value ?? item.Elements().FirstOrDefault(e => e.Name.LocalName == name)?.Value;

    public async Task<IReadOnlyList<PackageSearchResult>> SearchAsync(string query, bool prerelease, CancellationToken cancellationToken)
    {
        var url = $"{Search}?q={Uri.EscapeDataString(query)}&take=30&prerelease={(prerelease ? "true" : "false")}&semVerLevel=2.0.0";
        using var response = await Http.GetAsync(url, cancellationToken);
        response.EnsureSuccessStatusCode();
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));

        return json.RootElement.GetProperty("data").EnumerateArray().Select(package => new PackageSearchResult(
            Text(package, "id"),
            Text(package, "version"),
            Text(package, "description"),
            package.TryGetProperty("authors", out var authors) && authors.ValueKind == JsonValueKind.Array ? string.Join(", ", authors.EnumerateArray().Select(a => a.GetString())) : Text(package, "authors"),
            package.TryGetProperty("totalDownloads", out var downloads) && downloads.TryGetInt64(out var count) ? count : 0,
            package.TryGetProperty("verified", out var verified) && verified.ValueKind == JsonValueKind.True,
            Text(package, "projectUrl"))).ToList();
    }

    static string Text(JsonElement element, string name) =>
        element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() ?? "" : "";

    // Every version on nuget.org, newest first. Empty for a package that is not there, like one from a feed of your own.
    public async Task<IReadOnlyList<string>> VersionsAsync(string id, CancellationToken cancellationToken)
    {
        if (!PackageId().IsMatch(id))
            return [];

        using var response = await Http.GetAsync($"{Versions}/{id.ToLowerInvariant()}/index.json", cancellationToken);
        if (!response.IsSuccessStatusCode)
            return [];

        var index = await response.Content.ReadFromJsonAsync<JsonElement>(cancellationToken);
        return index.GetProperty("versions").EnumerateArray().Select(v => v.GetString()!).Reverse().ToList();
    }

    // The newest version of each package: the newest stable one, or the newest of all for a package that is on a
    // prerelease already. Packages that are not on nuget.org are left out.
    public async Task<IReadOnlyList<PackageVersion>> LatestAsync(IReadOnlyList<PackageVersion> packages, CancellationToken cancellationToken)
    {
        var latest = await Task.WhenAll(packages.DistinctBy(p => p.Id, StringComparer.OrdinalIgnoreCase).Select(async package =>
        {
            try
            {
                var versions = await VersionsAsync(package.Id, cancellationToken);
                var newest = package.Version.Contains('-') ? versions.FirstOrDefault() : versions.FirstOrDefault(v => !v.Contains('-'));
                return (package.Id, Version: newest);
            }
            catch (Exception e) when (e is HttpRequestException or TaskCanceledException or JsonException)
            {
                return (package.Id, Version: null);
            }
        }));
        return latest.Where(l => l.Version != null).Select(l => new PackageVersion(l.Id, l.Version!)).ToList();
    }

    [GeneratedRegex(@"^[A-Za-z0-9_][A-Za-z0-9_.\-]*$")]
    private static partial Regex PackageId();
}
