using Ide.Server.Common;
using Ide.Server.Completion;
using Ide.Server.Workspace;

namespace Ide.Server.Rpc.Endpoints;

public sealed class CompletionEndpoints(WorkspaceState workspace, Completions completions) : IRpcEndpoint
{
    // Every keystroke can ask again; only the newest list is still wanted.
    readonly LatestOnly requests = new();

    public async Task<CompletionList> GetCompletions(CompletionRequest request)
    {
        var cancellationToken = requests.Next();
        var document = workspace.TryGetDocument(request.Path);
        if (document == null)
            return new CompletionList(0, request.Offset, 0, []);

        try
        {
            return await completions.GetAsync(document, request.Offset, request.TriggerCharacter, cancellationToken);
        }
        catch (OperationCanceledException)
        {
            return new CompletionList(0, request.Offset, 0, []);
        }
    }

    public Task<CompletionDetails> GetCompletionDetails(CompletionDetailsRequest request) =>
        completions.DetailsAsync(request.ListId, request.Index, CancellationToken.None);
}
