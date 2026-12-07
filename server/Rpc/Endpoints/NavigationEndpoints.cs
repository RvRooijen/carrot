using Ide.Server.Common;
using Ide.Server.Navigation;
using Ide.Server.Styles;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis;

namespace Ide.Server.Rpc.Endpoints;

public sealed class NavigationEndpoints(WorkspaceState workspace, RazorSource razor, SourceLink sourceLink, LibrarySource librarySource) : IRpcEndpoint
{
    readonly LatestOnly usageSearches = new();

    public async Task<DefinitionResult> GoToDefinition(PositionRequest request)
    {
        if (librarySource.Handles(request.Path))
        {
            try
            {
                var target = await librarySource.DefinitionAsync(request.Path, request.Offset, CancellationToken.None);
                return target is var (path, line, column)
                    ? new DefinitionResult(path, 0, null, line, column, ReadOnly: true)
                    : new DefinitionResult(null, 0, "No source found");
            }
            catch (Exception e)
            {
                Console.Error.WriteLine(e);
                return new DefinitionResult(null, 0, e.Message);
            }
        }

        if (await SymbolAtAsync(request) is not var (document, symbol))
        {
            var css = await CssNavigation.TargetsAsync(workspace, request.Path, request.Offset, CancellationToken.None);
            return css.Count > 0 ? new DefinitionResult(css[0].Path, css[0].Offset, null) : new DefinitionResult(null, 0, "No symbol at the cursor");
        }

        var definition = await SymbolNavigation.DefinitionAsync(document.Project.Solution, symbol, CancellationToken.None);
        if (definition.Path != null)
            return definition;

        // Outside the solution: the library's own source, through SourceLink.
        var compilation = await document.Project.GetCompilationAsync();
        try
        {
            var found = await sourceLink.FindAsync(symbol, compilation!, CancellationToken.None);
            return found == null ? definition : new DefinitionResult(found.Path, 0, null, found.Line, found.Column, ReadOnly: true);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            return definition;
        }
    }

    // F12 and Ctrl+click: for an interface or an abstract or virtual member, the declaration and everything that
    // implements or overrides it, to choose from; otherwise the one definition. For a CSS class its rules, or from a
    // stylesheet where it is used.
    public async Task<DefinitionTargets> GetDefinitionTargets(PositionRequest request)
    {
        var found = librarySource.Handles(request.Path) ? null : await SymbolAtAsync(request);
        if (found == null && await CssNavigation.TargetsAsync(workspace, request.Path, request.Offset, CancellationToken.None) is { Count: > 0 } css)
            return new DefinitionTargets(css, null);

        if (found is var (document, symbol)
            && await SymbolNavigation.ImplementationsAsync(document.Project.Solution, symbol, CancellationToken.None) is { Count: > 0 } implementations)
        {
            var declaration = await SymbolNavigation.DefinitionAsync(document.Project.Solution, symbol, CancellationToken.None);
            var targets = new List<DefinitionTarget>();
            if (declaration.Path != null)
                targets.Add(SymbolNavigation.Target(symbol, declaration.Path, declaration.Offset, "declaration"));
            targets.AddRange(implementations);
            return new DefinitionTargets(targets, null);
        }

        var single = await GoToDefinition(request);
        if (single.Path == null)
            return new DefinitionTargets([], single.Message);
        return new DefinitionTargets([new DefinitionTarget("", "", single.Path, single.Offset, single.Line, single.Column, single.ReadOnly)], null);
    }

    public async Task<UsagesResult> FindUsages(PositionRequest request)
    {
        var cancellationToken = usageSearches.Next();
        var found = await SymbolAtAsync(request);
        if (found is not var (document, symbol))
        {
            try
            {
                return await CssNavigation.UsagesAsync(workspace, request.Path, request.Offset, cancellationToken) ?? new UsagesResult(null, [], "No symbol at the cursor");
            }
            catch (OperationCanceledException)
            {
                return new UsagesResult(null, [], "Cancelled");
            }
        }

        try
        {
            return await SymbolNavigation.UsagesAsync(document.Project.Solution, symbol, cancellationToken);
        }
        catch (OperationCanceledException)
        {
            return new UsagesResult(symbol.Name, [], "Cancelled");
        }
    }

    // In the solution with the Razor files as they are in the editor, also from C#, as those can use what is asked about.
    async Task<(Document Document, ISymbol Symbol)?> SymbolAtAsync(PositionRequest request)
    {
        if (await razor.SolutionAsync(CancellationToken.None) is not { } solution)
            return null;
        if (RazorSource.IsRazor(request.Path))
            return await RazorSource.SymbolAtAsync(solution, request.Path, request.Offset, CancellationToken.None) is { } inRazor ? (inRazor.Document, inRazor.Symbol) : null;

        var document = solution.GetDocumentIdsWithFilePath(request.Path).Select(id => solution.GetDocument(id)).FirstOrDefault(d => d != null);
        return document != null && await SymbolLocator.SymbolInAsync(document, request.Offset) is var (found, symbol, _) ? (found, symbol) : null;
    }
}
