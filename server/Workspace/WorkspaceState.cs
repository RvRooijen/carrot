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

    // The .sln/.slnx/.csproj that was opened.
    string? target;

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

        this.target = target;
        return new WorkspaceInfo(Path.GetFileName(target), target, ProjectFiles.Describe(Solution), diagnostics);
    }

    // The explorer's view again, after files were added, renamed or removed.
    public WorkspaceInfo Describe()
    {
        if (Solution == null || target == null)
            throw new InvalidOperationException("No workspace open");

        return new WorkspaceInfo(Path.GetFileName(target), target, ProjectFiles.Describe(Solution), []);
    }

    // Renames within the same folder. A Roslyn document keeps its text, including edits not yet saved.
    public async Task<string> RenameAsync(string path, string newName)
    {
        if (newName.Length == 0 || newName.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
            throw new InvalidOperationException($"'{newName}' is not a valid file name");

        var newPath = Path.Combine(Path.GetDirectoryName(path)!, newName);
        if (File.Exists(newPath) || Directory.Exists(newPath))
            throw new InvalidOperationException($"{newName} already exists");

        var document = TryGetDocument(path);
        File.Move(path, newPath);

        if (document != null)
        {
            var text = await document.GetTextAsync();
            var project = document.Project.RemoveDocument(document.Id);
            Solution = project.AddDocument(newName, text, document.Folders, newPath).Project.Solution;
        }
        else if (looseFiles.Remove(path, out var looseText))
        {
            looseFiles[newPath] = looseText;
        }

        return newPath;
    }

    public void Delete(string path)
    {
        var document = TryGetDocument(path);
        File.Delete(path);
        looseFiles.Remove(path);
        if (document != null)
            Solution = document.Project.RemoveDocument(document.Id).Solution;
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
