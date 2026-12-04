using Ide.Server.Rpc;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.MSBuild;
using Microsoft.CodeAnalysis.Text;

namespace Ide.Server.Workspace;

// The open solution as the editor sees it: edits live here in memory, disk is only touched on save.
public sealed class WorkspaceState
{
    MSBuildWorkspace? workspace;

    // Files outside the Roslyn workspace (json, md, ...): edited text lives here until saved.
    readonly Dictionary<string, string> looseFiles = new(StringComparer.OrdinalIgnoreCase);

    public Solution? Solution { get; private set; }

    public async Task<WorkspaceInfo> OpenAsync(string path)
    {
        var target = FindWorkspaceFile(path)
            ?? throw new InvalidOperationException($"No .sln, .slnx or .csproj found in {path}");

        workspace?.Dispose();
        workspace = MSBuildWorkspace.Create();
        looseFiles.Clear();

        var diagnostics = new List<string>();
        workspace.RegisterWorkspaceFailedHandler(e => diagnostics.Add(e.Diagnostic.Message));

        Solution = target.EndsWith(".csproj", StringComparison.OrdinalIgnoreCase)
            ? (await workspace.OpenProjectAsync(target)).Solution
            : await workspace.OpenSolutionAsync(target);

        return new WorkspaceInfo(Path.GetFileName(target), target, ProjectFiles.Describe(Solution), diagnostics);
    }

    public Document? TryGetDocument(string path)
    {
        var id = Solution?.GetDocumentIdsWithFilePath(path).FirstOrDefault();
        return id == null ? null : Solution!.GetDocument(id);
    }

    public Document GetDocument(string path) =>
        TryGetDocument(path) ?? throw new InvalidOperationException($"Document not in workspace: {path}");

    public async Task<string> GetTextAsync(string path)
    {
        var document = TryGetDocument(path);
        if (document != null)
            return (await document.GetTextAsync()).ToString();

        return looseFiles.TryGetValue(path, out var text) ? text : await File.ReadAllTextAsync(path);
    }

    public void SetText(string path, string text)
    {
        var document = TryGetDocument(path);
        if (document == null)
            looseFiles[path] = text;
        else
            Solution = document.Project.Solution.WithDocumentText(document.Id, SourceText.From(text));
    }

    public async Task SaveAsync(string path) => await File.WriteAllTextAsync(path, await GetTextAsync(path));

    static string? FindWorkspaceFile(string path)
    {
        if (File.Exists(path))
            return path;

        if (!Directory.Exists(path))
            return null;

        foreach (var pattern in new[] { "*.slnx", "*.sln", "*.csproj" })
        {
            var match = Directory.EnumerateFiles(path, pattern).OrderBy(f => f).FirstOrDefault();
            if (match != null)
                return match;
        }

        return null;
    }
}
