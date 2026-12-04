using System.Text.RegularExpressions;
using Ide.Server.Common;
using Ide.Server.Search;
using Ide.Server.Workspace;

namespace Ide.Server.Rpc.Endpoints;

public sealed class SearchEndpoints(WorkspaceState workspace) : IRpcEndpoint
{
    // Every keystroke searches again; only the last one is still wanted.
    readonly LatestOnly searches = new();

    readonly LatestOnly finds = new();

    public async Task<FindInFilesResult> FindInFiles(FindInFilesRequest request)
    {
        var cancellationToken = finds.Next();
        try
        {
            return await Server.Search.FindInFiles.RunAsync(workspace, request, cancellationToken);
        }
        catch (OperationCanceledException)
        {
            return new FindInFilesResult([], false, null);
        }
        catch (RegexMatchTimeoutException)
        {
            return new FindInFilesResult([], false, "The regex takes too long");
        }
    }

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
