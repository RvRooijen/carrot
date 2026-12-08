using Ide.Server.Rpc;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.MSBuild;
using Microsoft.CodeAnalysis.Text;

namespace Ide.Server.Workspace;

// The open solution as the editor sees it: edits live here in memory, disk is only touched on save.
public sealed class WorkspaceState(ClientNotifications notifications)
{
    MSBuildWorkspace? workspace;

    // Files outside the Roslyn workspace (json, md, ...): edited text lives here until saved.
    readonly Dictionary<string, string> looseFiles = new(StringComparer.OrdinalIgnoreCase);

    public Solution? Solution { get; private set; }

    // The .sln/.slnx/.csproj that was opened.
    string? target;

    // The folder of what was opened: where .ide (run profiles) is.
    public string? Folder => target == null ? null : Path.GetDirectoryName(target);

    public async Task<WorkspaceInfo> OpenAsync(string path)
    {
        var target = FindWorkspaceFile(path)
            ?? throw new InvalidOperationException($"No .sln, .slnx or .csproj found in {path}");

        workspace?.Dispose();
        workspace = MSBuildWorkspace.Create();
        looseFiles.Clear();

        var diagnostics = new List<string>();
        workspace.RegisterWorkspaceFailedHandler(e => diagnostics.Add(e.Diagnostic.Message));

        // Roslyn reports per project; a project is done when its references are resolved.
        var total = CountProjects(target);
        var loaded = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var progress = new Progress<ProjectLoadProgress>(p =>
        {
            if (p.Operation == ProjectLoadOperation.Resolve)
                lock (loaded) loaded.Add(p.FilePath);
            notifications.Progress("workspace", $"Loading {Path.GetFileNameWithoutExtension(p.FilePath)}", Math.Min(1, loaded.Count / (double)total));
        });

        notifications.Progress("workspace", $"Loading {Path.GetFileName(target)}", 0);
        try
        {
            Solution = target.EndsWith(".csproj", StringComparison.OrdinalIgnoreCase)
                ? (await workspace.OpenProjectAsync(target, progress: progress)).Solution
                : await workspace.OpenSolutionAsync(target, progress: progress);
        }
        finally
        {
            notifications.Done("workspace");
        }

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

    // A new file on disk, and in the project whose folder it is in when it is C#.
    public async Task CreateAsync(string path, string text)
    {
        if (File.Exists(path))
            throw new InvalidOperationException($"{Path.GetFileName(path)} already exists");

        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        await File.WriteAllTextAsync(path, text);

        var project = Solution?.Projects
            .Where(p => p.FilePath != null && path.StartsWith(Path.GetDirectoryName(p.FilePath)! + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            .OrderByDescending(p => p.FilePath!.Length)
            .FirstOrDefault();
        if (project != null && path.EndsWith(".cs", StringComparison.OrdinalIgnoreCase))
        {
            var relative = Path.GetRelativePath(Path.GetDirectoryName(project.FilePath)!, Path.GetDirectoryName(path)!);
            var folders = relative == "." ? [] : relative.Split(Path.DirectorySeparatorChar);
            Solution = project.AddDocument(Path.GetFileName(path), SourceText.From(text), folders, path).Project.Solution;
        }
    }

    public void Delete(string path)
    {
        var document = TryGetDocument(path);
        File.Delete(path);
        looseFiles.Remove(path);
        if (document != null)
            Solution = document.Project.RemoveDocument(document.Id).Solution;
    }

    // For refactorings that change more than the file in the editor; they hand back the solution they made.
    public void Replace(Solution solution) => Solution = solution;

    // A solution that is already loaded (the tests' in-memory ones), as if `target` had been opened.
    public void Use(Solution solution, string target)
    {
        Solution = solution;
        this.target = target;
    }

    public Document? TryGetDocument(string path)
    {
        var id = Solution?.GetDocumentIdsWithFilePath(path).FirstOrDefault();
        return id == null ? null : Solution!.GetDocument(id);
    }

    // A .razor or .cshtml file: not C# itself, but the Razor generator makes C# of it.
    public TextDocument? TryGetAdditionalDocument(string path) =>
        Solution?.GetDocumentIdsWithFilePath(path).Select(id => Solution.GetAdditionalDocument(id)).FirstOrDefault(d => d != null);

    public Document GetDocument(string path) =>
        TryGetDocument(path) ?? throw new InvalidOperationException($"Document not in workspace: {path}");

    public async Task<string> GetTextAsync(string path)
    {
        var document = TryGetDocument(path);
        if (document != null)
            return (await document.GetTextAsync()).ToString();

        return looseFiles.TryGetValue(path, out var text) ? text : await File.ReadAllTextAsync(path);
    }

    // Files that changed on disk outside the editor, like by git: their text is read again. False when that is not
    // enough and the solution has to be opened again, as a project changed or a source file came or went.
    public async Task<bool> RereadAsync(IReadOnlyList<string> paths)
    {
        if (Solution == null)
            return false;

        foreach (var path in paths)
        {
            looseFiles.Remove(path);
            var extension = Path.GetExtension(path).ToLowerInvariant();
            if (extension is ".csproj" or ".props" or ".targets" or ".sln" or ".slnx")
                return false;

            var exists = File.Exists(path);
            if (TryGetDocument(path) is { } document)
            {
                if (!exists)
                    return false;
                Solution = Solution.WithDocumentText(document.Id, SourceText.From(await File.ReadAllTextAsync(path)));
            }
            else if (TryGetAdditionalDocument(path) is { } additional)
            {
                if (!exists)
                    return false;
                Solution = Solution.WithAdditionalDocumentText(additional.Id, SourceText.From(await File.ReadAllTextAsync(path), System.Text.Encoding.UTF8));
            }
            else if (exists && extension is ".cs" or ".razor" or ".cshtml")
            {
                return false;
            }
        }
        return true;
    }

    public IReadOnlyList<(string Path, string Text)> EditedLooseFiles() => looseFiles.Select(f => (f.Key, f.Value)).ToList();

    public void SetText(string path, string text)
    {
        var document = TryGetDocument(path);
        if (document == null)
            looseFiles[path] = text;
        else
            Solution = document.Project.Solution.WithDocumentText(document.Id, SourceText.From(text));
    }

    public async Task SaveAsync(string path)
    {
        var text = await GetTextAsync(path);
        await File.WriteAllTextAsync(path, text);

        // Not while typing: the C# generated from half a tag is full of errors.
        if (TryGetAdditionalDocument(path) is { } additional)
            Solution = additional.Project.Solution.WithAdditionalDocumentText(additional.Id, SourceText.From(text, System.Text.Encoding.UTF8));
    }

    // How many projects the solution lists, to tell how far loading is: a .sln names them in Project lines,
    // a .slnx in Project elements.
    static int CountProjects(string target)
    {
        if (target.EndsWith(".csproj", StringComparison.OrdinalIgnoreCase))
            return 1;
        var text = File.ReadAllText(target);
        var count = target.EndsWith(".slnx", StringComparison.OrdinalIgnoreCase)
            ? System.Text.RegularExpressions.Regex.Matches(text, @"<Project\s+Path=""[^""]+\.csproj""").Count
            : System.Text.RegularExpressions.Regex.Matches(text, @"^Project\(.*\.csproj""", System.Text.RegularExpressions.RegexOptions.Multiline).Count;
        return Math.Max(count, 1);
    }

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
