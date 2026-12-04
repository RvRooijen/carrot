using Ide.Server.Actions;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.FindSymbols;
using Microsoft.CodeAnalysis.MSBuild;
using Microsoft.CodeAnalysis.Text;

namespace Ide.Server;

public sealed class IdeService
{
    MSBuildWorkspace? workspace;

    // Edits from the editor live here in memory; disk is only touched on save.
    Solution? solution;

    public async Task<WorkspaceInfo> OpenWorkspace(OpenWorkspaceRequest request)
    {
        var target = FindWorkspaceFile(request.Path)
            ?? throw new InvalidOperationException($"No .sln, .slnx or .csproj found in {request.Path}");

        workspace?.Dispose();
        workspace = MSBuildWorkspace.Create();

        var diagnostics = new List<string>();
        workspace.RegisterWorkspaceFailedHandler(e => diagnostics.Add(e.Diagnostic.Message));

        solution = target.EndsWith(".csproj", StringComparison.OrdinalIgnoreCase)
            ? (await workspace.OpenProjectAsync(target)).Solution
            : await workspace.OpenSolutionAsync(target);

        var projectDirectories = solution.Projects
            .Select(p => Path.GetDirectoryName(p.FilePath))
            .OfType<string>()
            .ToHashSet(StringComparer.OrdinalIgnoreCase);

        var projects = solution.Projects
            .OrderBy(p => p.Name)
            .Select(p =>
            {
                var directory = Path.GetDirectoryName(p.FilePath) ?? "";
                var documents = p.Documents.Select(d => d.FilePath).OfType<string>().Where(f => !IsGenerated(f));
                var files = directory.Length > 0 ? ProjectFiles(directory, projectDirectories) : [];
                return new ProjectInfo(p.Name, directory, documents.Concat(files).Distinct(StringComparer.OrdinalIgnoreCase).Order().ToList());
            })
            .ToList();

        looseFiles.Clear();

        return new WorkspaceInfo(Path.GetFileName(target), projects, diagnostics);
    }

    // Files outside the Roslyn workspace (json, md, ...): edited text lives here until saved.
    readonly Dictionary<string, string> looseFiles = new(StringComparer.OrdinalIgnoreCase);

    public async Task<string> GetDocumentText(DocumentRequest request)
    {
        var document = TryGetDocument(request.Path);
        if (document != null)
            return (await document.GetTextAsync()).ToString();

        return looseFiles.TryGetValue(request.Path, out var text) ? text : await File.ReadAllTextAsync(request.Path);
    }

    public void UpdateDocument(UpdateDocumentRequest request)
    {
        var document = TryGetDocument(request.Path);
        if (document == null)
            looseFiles[request.Path] = request.Text;
        else
            solution = document.Project.Solution.WithDocumentText(document.Id, SourceText.From(request.Text));
    }

    public async Task SaveDocument(DocumentRequest request)
    {
        var text = await GetDocumentText(request);
        await File.WriteAllTextAsync(request.Path, text);
    }

    public async Task<SymbolInfo?> GetSymbolAt(PositionRequest request)
    {
        var (symbol, span) = await FindSymbol(request.Path, request.Offset);
        if (symbol == null)
            return null;

        return new SymbolInfo(
            symbol.Name,
            DescribeKind(symbol),
            symbol.ToDisplayString(SymbolDisplayFormat.CSharpErrorMessageFormat),
            span.Start,
            span.Length);
    }

    public async Task<IReadOnlyList<ActionInfo>> GetActions(PositionRequest request)
    {
        var (symbol, _) = await FindSymbol(request.Path, request.Offset);
        if (symbol == null)
            return [];

        return ActionRegistry.For(symbol).Select(a => new ActionInfo(a.Id, a.Title)).ToList();
    }

    public async Task<ActionResult> RunAction(RunActionRequest request)
    {
        var action = ActionRegistry.Find(request.ActionId);
        var (symbol, _) = await FindSymbol(request.Path, request.Offset);

        if (action == null || symbol == null || !action.AppliesTo(symbol))
            return new ActionResult(false, "Action does not apply here", []);

        if (action.Run == null)
            return new ActionResult(false, $"Not implemented yet: {action.Title} on {symbol.Name}", []);

        try
        {
            return await action.Run(new ActionContext(GetDocument(request.Path), symbol), CancellationToken.None);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            return new ActionResult(false, $"{action.Title} failed: {e.Message}", []);
        }
    }

    public async Task<GenerateMenu?> GetGenerateActions(PositionRequest request)
    {
        var (document, type) = await FindType(request.Path, request.Offset);
        if (type == null)
            return null;

        var model = await document.GetSemanticModelAsync();
        if (model!.GetDeclaredSymbol(type) is not INamedTypeSymbol symbol)
            return null;

        var actions = GenerateRegistry.All
            .Where(a => a.AppliesTo(symbol))
            .Select(a => new ActionInfo(a.Id, a.Title))
            .ToList();

        return new GenerateMenu(symbol.Name, actions);
    }

    public Task<IReadOnlyList<string>> GetTypeNames(PositionRequest request) =>
        TypeLookup.NamesAsync(GetDocument(request.Path), request.Offset, CancellationToken.None);

    public Task<IReadOnlyList<bool>> ValidateTypes(ValidateTypesRequest request) =>
        TypeLookup.ValidateAsync(GetDocument(request.Path), request.Offset, request.Types, CancellationToken.None);

    public async Task<ActionResult> GenerateMethod(GenerateMethodRequest request)
    {
        var (document, type) = await FindType(request.Path, request.Offset);
        if (type == null)
            return new ActionResult(false, "Cursor is not inside a type", []);

        try
        {
            return await Actions.GenerateMethod.RunAsync(document, type, request, CancellationToken.None);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            return new ActionResult(false, $"Generate method failed: {e.Message}", []);
        }
    }

    public async Task<IReadOnlyList<DiagnosticInfo>> GetDiagnostics(DocumentRequest request)
    {
        var document = TryGetDocument(request.Path);
        return document == null ? [] : await Diagnostics.ForDocumentAsync(document, CancellationToken.None);
    }

    CancellationTokenSource? solutionDiagnostics;

    // A newer request cancels the older one; the app asks again after every edit.
    public async Task<IReadOnlyList<DiagnosticInfo>?> GetSolutionDiagnostics(object? request = null)
    {
        if (solution == null)
            return [];

        solutionDiagnostics?.Cancel();
        var cancellation = solutionDiagnostics = new CancellationTokenSource();

        try
        {
            return await Diagnostics.ForSolutionAsync(solution, IsGenerated, cancellation.Token);
        }
        catch (OperationCanceledException)
        {
            return null;
        }
    }

    CancellationTokenSource? search;

    public async Task<IReadOnlyList<SearchResult>> Search(SearchRequest request)
    {
        if (solution == null)
            return [];

        search?.Cancel();
        var cancellation = search = new CancellationTokenSource();

        try
        {
            return await Server.Search.RunAsync(solution, request.Query, IsGenerated, cancellation.Token);
        }
        catch (OperationCanceledException)
        {
            return [];
        }
    }

    // One preview at a time: a newer signature cancels the Claude call for the older one.
    CancellationTokenSource? preview;

    public async Task<MethodPreview> PreviewMethod(GenerateMethodRequest request)
    {
        preview?.Cancel();
        var cancellation = preview = new CancellationTokenSource();

        var (document, type) = await FindType(request.Path, request.Offset);
        if (type == null)
            return new MethodPreview(false, "Cursor is not inside a type", null, null);

        try
        {
            return await Actions.GenerateMethod.PreviewAsync(document, type, request, cancellation.Token);
        }
        catch (OperationCanceledException)
        {
            return new MethodPreview(false, "Cancelled", null, null);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            return new MethodPreview(false, e.Message, null, null);
        }
    }

    public void CancelPreview(object? request = null) => preview?.Cancel();

    async Task<(Document Document, TypeDeclarationSyntax? Type)> FindType(string path, int offset)
    {
        var document = TryGetDocument(path);
        if (document == null)
            return (null!, null);

        var root = await document.GetSyntaxRootAsync();
        var token = root!.FindToken(Math.Clamp(offset, 0, root.FullSpan.End));
        return (document, token.Parent?.AncestorsAndSelf().OfType<TypeDeclarationSyntax>().FirstOrDefault());
    }

    async Task<(ISymbol? Symbol, TextSpan Span)> FindSymbol(string path, int offset)
    {
        var document = TryGetDocument(path);
        if (document == null)
            return (null, default);

        var root = await document.GetSyntaxRootAsync();
        if (root == null)
            return (null, default);

        // Cursor right after an identifier should still count as being on it.
        foreach (var position in new[] { offset, offset - 1 })
        {
            if (position < 0 || position >= root.FullSpan.End)
                continue;

            var token = root.FindToken(position);
            if (!token.Span.Contains(position))
                continue;

            var symbol = await SymbolFinder.FindSymbolAtPositionAsync(document, position);
            if (symbol != null)
                return (symbol, token.Span);
        }

        return (null, default);
    }

    Document? TryGetDocument(string path)
    {
        var id = solution?.GetDocumentIdsWithFilePath(path).FirstOrDefault();
        return id == null ? null : solution!.GetDocument(id);
    }

    Document GetDocument(string path)
    {
        if (solution == null)
            throw new InvalidOperationException("No workspace open");

        var id = solution.GetDocumentIdsWithFilePath(path).FirstOrDefault()
            ?? throw new InvalidOperationException($"Document not in workspace: {path}");

        return solution.GetDocument(id)!;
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

    const int MaxFilesPerProject = 5000;

    // Everything in the project folder, skipping build output, hidden folders and folders of other projects.
    static List<string> ProjectFiles(string directory, IReadOnlySet<string> projectDirectories)
    {
        var files = new List<string>();
        var pending = new Stack<string>([directory]);

        while (pending.TryPop(out var current) && files.Count < MaxFilesPerProject)
        {
            try
            {
                files.AddRange(Directory.GetFiles(current));
                foreach (var sub in Directory.GetDirectories(current))
                {
                    var name = Path.GetFileName(sub);
                    if (name.StartsWith('.') || name is "bin" or "obj" or "node_modules" || projectDirectories.Contains(sub))
                        continue;
                    pending.Push(sub);
                }
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                // Unreadable folder, leave it out.
            }
        }

        return files;
    }

    static bool IsGenerated(string path)
    {
        var separator = Path.DirectorySeparatorChar;
        return path.Contains($"{separator}obj{separator}") || path.Contains($"{separator}bin{separator}");
    }

    static string DescribeKind(ISymbol symbol) => symbol switch
    {
        INamedTypeSymbol type => type.TypeKind.ToString(),
        IMethodSymbol method => method.MethodKind == MethodKind.Ordinary ? "Method" : method.MethodKind.ToString(),
        _ => symbol.Kind.ToString(),
    };
}
