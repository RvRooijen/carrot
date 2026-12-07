using System.Text.RegularExpressions;
using Ide.Server.Rpc;
using Ide.Server.Workspace;

namespace Ide.Server.Styles;

// The stylesheets that apply to a markup file, as the editor has them now. Those are the ones it links to itself, or
// else the ones linked anywhere in its project and the projects next to it (a layout, App.razor, index.html). When
// nothing is linked it is every stylesheet there.
public static partial class Stylesheets
{
    static readonly string[] MarkupExtensions = [".html", ".htm", ".cshtml", ".razor"];

    public static async Task<IReadOnlyList<Stylesheet>> ForAsync(WorkspaceState workspace, string path)
    {
        if (workspace.Solution == null)
            return [];

        var files = RelatedFiles(ProjectFiles.Describe(workspace.Solution), path);
        var sheets = files.Where(f => HasExtension(f, ".css") && !IsIsolated(f)).ToList();

        var linked = await LinkedAsync(workspace, [path], sheets);
        if (linked.Count == 0)
            linked = await LinkedAsync(workspace, files.Where(IsMarkup), sheets);
        if (linked.Count == 0)
            linked = sheets.Where(f => !HasExtension(f, ".min.css") || !sheets.Contains(f[..^".min.css".Length] + ".css", StringComparer.OrdinalIgnoreCase)).ToList();

        // CSS isolation: Page.razor.css is only for Page.razor.
        linked.AddRange(files.Where(f => f.Equals(path + ".css", StringComparison.OrdinalIgnoreCase)));

        var result = new List<Stylesheet>();
        foreach (var file in linked.Where(File.Exists))
            result.Add(new Stylesheet(file, await workspace.GetTextAsync(file)));
        return result;
    }

    // The files of the project the file is in, and of the projects it references or that reference it.
    public static List<string> RelatedFiles(IReadOnlyList<ProjectInfo> projects, string path)
    {
        var own = projects
            .Where(p => p.Directory.Length > 0 && path.StartsWith(p.Directory + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            .MaxBy(p => p.Directory.Length);
        if (own == null)
            return [];

        return projects
            .Where(p => p == own || own.References.Contains(p.Name) || p.References.Contains(own.Name))
            .OrderByDescending(p => p == own)
            .SelectMany(p => p.Files)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
    }

    static async Task<List<string>> LinkedAsync(WorkspaceState workspace, IEnumerable<string> markupFiles, List<string> sheets)
    {
        var linked = new List<string>();
        foreach (var markup in markupFiles.Where(File.Exists))
        {
            var text = await workspace.GetTextAsync(markup);
            foreach (var href in LinkTag().Matches(text).SelectMany(link => CssPath().Matches(link.Value)).Select(m => m.Value))
            {
                var suffix = "/" + WithoutLeadingPath(href);
                var sheet = sheets
                    .Where(f => f.Replace('\\', '/').EndsWith(suffix, StringComparison.OrdinalIgnoreCase))
                    .MinBy(f => f.Length);
                if (sheet != null && !linked.Contains(sheet))
                    linked.Add(sheet);
            }
        }
        return linked;
    }

    public static bool IsMarkup(string path) => MarkupExtensions.Any(e => HasExtension(path, e));

    public static string WithoutLeadingPath(string url) => LeadingPath().Replace(url, "");

    static bool HasExtension(string path, string extension) => path.EndsWith(extension, StringComparison.OrdinalIgnoreCase);

    static bool IsIsolated(string path) => HasExtension(path, ".razor.css") || HasExtension(path, ".cshtml.css");

    [GeneratedRegex(@"<link\b[^>]*>", RegexOptions.IgnoreCase)]
    private static partial Regex LinkTag();

    // Any path in the tag and not just the value of href, as Blazor has href="@Assets["app.css"]".
    [GeneratedRegex(@"[\w~./\-]+\.css\b", RegexOptions.IgnoreCase)]
    private static partial Regex CssPath();

    // ~/, ../ and the _content/Library/ of a Razor class library are not in the path on disk.
    [GeneratedRegex(@"^(?:~|\.{1,2}|/)*(?:_content/[^/]+/)?")]
    private static partial Regex LeadingPath();
}
