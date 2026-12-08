using Ide.Server.Rpc;
using Ide.Server.Workspace;

namespace Ide.Server.Styles;

// The components of a file's project and the projects next to it, for the preview to fill in.
public static class RazorComponents
{
    const long MaxFileSize = 1_000_000;

    public static async Task<IReadOnlyList<RazorComponent>> ForAsync(WorkspaceState workspace, string path)
    {
        if (workspace.Solution == null)
            return [];

        var components = new Dictionary<string, RazorComponent>();
        foreach (var file in Stylesheets.RelatedFiles(ProjectFiles.Describe(workspace.Solution), path))
        {
            var name = Path.GetFileNameWithoutExtension(file);
            if (!file.EndsWith(".razor", StringComparison.OrdinalIgnoreCase) || name == "_Imports" || components.ContainsKey(name))
                continue;
            if (new FileInfo(file) is not { Exists: true, Length: <= MaxFileSize })
                continue;

            var styles = File.Exists(file + ".css") ? await workspace.GetTextAsync(file + ".css") : null;
            var code = File.Exists(file + ".cs") ? await workspace.GetTextAsync(file + ".cs") : null;
            components[name] = new RazorComponent(name, file, await workspace.GetTextAsync(file), styles, code);
        }
        return components.Values.ToList();
    }
}
