using Ide.Server.Common;
using Ide.Server.Completion;
using Ide.Server.Styles;
using Ide.Server.Templates;
using Ide.Server.Workspace;

namespace Ide.Server.Rpc.Endpoints;

public sealed class CompletionEndpoints(WorkspaceState workspace, Completions completions) : IRpcEndpoint
{
    // Every keystroke can ask again; only the newest list is still wanted.
    readonly LatestOnly requests = new();
    readonly LatestOnly elementRequests = new();

    public async Task<CompletionList> GetCompletions(CompletionRequest request)
    {
        var cancellationToken = requests.Next();
        var document = workspace.TryGetDocument(request.Path);
        if (document == null)
            return new CompletionList(0, request.Offset, 0, []);

        try
        {
            var list = await completions.GetAsync(document, request.Offset, request.TriggerCharacter, cancellationToken);
            var context = await TemplateContexts.AtAsync(document, request.Offset, cancellationToken);
            return list with { Context = context.Context, TypeName = context.TypeName };
        }
        catch (OperationCanceledException)
        {
            return new CompletionList(0, request.Offset, 0, []);
        }
    }

    public async Task<TemplateContext> GetTemplateContext(PositionRequest request)
    {
        var document = workspace.TryGetDocument(request.Path);
        return document == null ? new TemplateContext("none", null) : await TemplateContexts.AtAsync(document, request.Offset, CancellationToken.None);
    }

    public Task<CompletionDetails> GetCompletionDetails(CompletionDetailsRequest request) =>
        completions.DetailsAsync(request.ListId, request.Index, CancellationToken.None);

    public Task<IReadOnlyList<Stylesheet>> GetStylesheets(DocumentRequest request) => Stylesheets.ForAsync(workspace, request.Path);

    public async Task<IReadOnlyList<ElementUsage>> GetMarkupElements(DocumentRequest request)
    {
        try
        {
            return await MarkupElements.ForAsync(workspace, request.Path, elementRequests.Next());
        }
        catch (OperationCanceledException)
        {
            return [];
        }
    }
}
