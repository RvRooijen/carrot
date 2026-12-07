using System.Text.RegularExpressions;
using Ide.Server.Rpc;
using Ide.Server.Workspace;

namespace Ide.Server.Styles;

// The elements with classes that are used in a file's project and the projects next to it, most used first.
// Classes that come from an expression are left out, as their names are not in the markup.
public static partial class MarkupElements
{
    const int MaxElements = 500;
    const long MaxFileSize = 1_000_000;

    public static async Task<IReadOnlyList<ElementUsage>> ForAsync(WorkspaceState workspace, string path, CancellationToken cancellationToken)
    {
        if (workspace.Solution == null)
            return [];

        var found = new Dictionary<(string Tag, string Classes), ElementUsage>();
        foreach (var file in Stylesheets.RelatedFiles(ProjectFiles.Describe(workspace.Solution), path).Where(Stylesheets.IsMarkup))
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (!File.Exists(file) || new FileInfo(file).Length > MaxFileSize)
                continue;

            foreach (Match match in ElementWithClass().Matches(await workspace.GetTextAsync(file)))
            {
                var tag = match.Groups["tag"].Value;
                var classes = string.Join(' ', match.Groups["classes"].Value.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
                if (classes.Length == 0)
                    continue;

                found[(tag, classes)] = found.TryGetValue((tag, classes), out var known)
                    ? known with { Count = known.Count + 1 }
                    : new ElementUsage(tag, classes, 1, file, match.Index);
            }
        }

        return found.Values.OrderByDescending(e => e.Count).Take(MaxElements).ToList();
    }

    // Lowercase only: a tag with a capital is a component.
    [GeneratedRegex("""<(?<tag>[a-z][a-z0-9-]*)(?=\s)(?:[^<>"']|"[^"]*"|'[^']*')*?\sclass\s*=\s*(?<quote>["'])(?<classes>[^"'@<>]*)\k<quote>""")]
    private static partial Regex ElementWithClass();
}
