using Ide.Server.Workspace;

namespace Ide.Server.Styles;

// Images and fonts that markup and stylesheets refer to, for the preview. Only files of the project itself and the
// projects next to it.
public static class Assets
{
    const long MaxSize = 3_000_000;

    static readonly Dictionary<string, string> MediaTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        [".png"] = "image/png",
        [".jpg"] = "image/jpeg",
        [".jpeg"] = "image/jpeg",
        [".gif"] = "image/gif",
        [".webp"] = "image/webp",
        [".avif"] = "image/avif",
        [".svg"] = "image/svg+xml",
        [".ico"] = "image/x-icon",
        [".woff"] = "font/woff",
        [".woff2"] = "font/woff2",
        [".ttf"] = "font/ttf",
        [".otf"] = "font/otf",
    };

    public static async Task<string?> DataUrlAsync(WorkspaceState workspace, string from, string url)
    {
        if (workspace.Solution == null || Find(Stylesheets.RelatedFiles(ProjectFiles.Describe(workspace.Solution), from), from, url) is not { } path)
            return null;
        if (!MediaTypes.TryGetValue(Path.GetExtension(path), out var type) || new FileInfo(path) is not { Exists: true, Length: <= MaxSize })
            return null;
        return $"data:{type};base64,{Convert.ToBase64String(await File.ReadAllBytesAsync(path))}";
    }

    // Beside the file it is written in, or else from a wwwroot, which is where the site starts.
    static string? Find(IReadOnlyList<string> files, string from, string url)
    {
        url = Uri.UnescapeDataString(url.Split('?', '#')[0]);
        if (url.Length == 0 || url.Contains("://") || url.StartsWith("//"))
            return null;

        if (!url.StartsWith('/') && !url.StartsWith('~'))
        {
            var beside = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(from)!, url));
            if (files.FirstOrDefault(f => f.Equals(beside, StringComparison.OrdinalIgnoreCase)) is { } found)
                return found;
        }

        var suffix = "/wwwroot/" + Stylesheets.WithoutLeadingPath(url);
        return files.FirstOrDefault(f => f.Replace('\\', '/').EndsWith(suffix, StringComparison.OrdinalIgnoreCase));
    }
}
