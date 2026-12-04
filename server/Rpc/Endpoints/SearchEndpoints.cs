using Ide.Server.Common;
using Ide.Server.Search;
using Ide.Server.Workspace;

namespace Ide.Server.Rpc.Endpoints;

public sealed class SearchEndpoints(WorkspaceState workspace) : IRpcEndpoint
{
    // Every keystroke searches again; only the last one is still wanted.
    readonly LatestOnly searches = new();

    public async Task<IReadOnlyList<SearchResult>> Search(SearchRequest request)
    {
        var cancellationToken = searches.Next();
        if (workspace.Solution == null)
            return [];

        try
        {
            return await SymbolSearch.RunAsync(workspace.Solution, request.Query, cancellationToken);
        }
        catch (OperationCanceledException)
        {
            return [];
        }
    }
}
