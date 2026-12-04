using Ide.Server.Common;
using Ide.Server.Navigation;
using Ide.Server.Workspace;

namespace Ide.Server.Rpc.Endpoints;

public sealed class NavigationEndpoints(WorkspaceState workspace, SymbolLocator locator) : IRpcEndpoint
{
    readonly LatestOnly usageSearches = new();

    public async Task<DefinitionResult> GoToDefinition(PositionRequest request)
    {
        if (await locator.SymbolAtAsync(request.Path, request.Offset) is not var (_, symbol, _))
            return new DefinitionResult(null, 0, "No symbol at the cursor");

        return SymbolNavigation.Definition(symbol);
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
