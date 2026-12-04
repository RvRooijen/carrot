using Ide.Server.Common;
using Ide.Server.Navigation;
using Ide.Server.Workspace;

namespace Ide.Server.Rpc.Endpoints;

public sealed class NavigationEndpoints(WorkspaceState workspace, SymbolLocator locator, SourceLink sourceLink, LibrarySource librarySource) : IRpcEndpoint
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

        if (await locator.SymbolAtAsync(request.Path, request.Offset) is not var (document, symbol, _))
            return new DefinitionResult(null, 0, "No symbol at the cursor");

        var definition = SymbolNavigation.Definition(symbol);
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

    public async Task<UsagesResult> FindUsages(PositionRequest request)
    {
        var cancellationToken = usageSearches.Next();
        if (workspace.Solution is not { } solution || await locator.SymbolAtAsync(request.Path, request.Offset) is not var (_, symbol, _))
            return new UsagesResult(null, [], "No symbol at the cursor");

        try
        {
            return await SymbolNavigation.UsagesAsync(solution, symbol, cancellationToken);
        }
        catch (OperationCanceledException)
        {
            return new UsagesResult(symbol.Name, [], "Cancelled");
        }
    }
}
