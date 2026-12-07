using Ide.Server.Common;
using Ide.Server.Completion;
using Ide.Server.Styles;
using Ide.Server.Templates;
using Ide.Server.Workspace;

namespace Ide.Server.Rpc.Endpoints;

public sealed class CompletionEndpoints(WorkspaceState workspace, RazorSource razor, Completions completions) : IRpcEndpoint
{
    // Every keystroke can ask again; only the newest list is still wanted.
    readonly LatestOnly requests = new();
    readonly LatestOnly elementRequests = new();

    public async Task<CompletionList> GetCompletions(CompletionRequest request)
    {
        var cancellationToken = requests.Next();
        var document = workspace.TryGetDocument(request.Path);
        if (document == null && !RazorSource.IsRazor(request.Path))
            return new CompletionList(0, request.Offset, 0, []);

        try
        {
            if (document == null)
            {
                if (await razor.CodeAtAsync(request.Path, request.Offset, cancellationToken) is not { } code)
                    return new CompletionList(0, request.Offset, 0, []);
                var inRazor = await completions.GetAsync(code, request.TriggerCharacter, cancellationToken);
                var templates = await TemplateContexts.AtAsync(code, cancellationToken);
                return inRazor with { Context = templates.Context, TypeName = templates.TypeName };
            }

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
        if (document != null)
            return await TemplateContexts.AtAsync(document, request.Offset, CancellationToken.None);

        var code = RazorSource.IsRazor(request.Path) ? await razor.CodeAtAsync(request.Path, request.Offset, CancellationToken.None) : null;
        return code == null ? new TemplateContext("none", null) : await TemplateContexts.AtAsync(code, CancellationToken.None);
    }

    public Task<CompletionDetails> GetCompletionDetails(CompletionDetailsRequest request) =>
        completions.DetailsAsync(request.ListId, request.Index, CancellationToken.None);

    public Task<IReadOnlyList<Stylesheet>> GetStylesheets(DocumentRequest request) => Stylesheets.ForAsync(workspace, request.Path);

    public Task<string?> GetAsset(AssetRequest request) => Assets.DataUrlAsync(workspace, request.From, request.Url);

    public Task<IReadOnlyList<RazorComponent>> GetComponents(DocumentRequest request) => RazorComponents.ForAsync(workspace, request.Path);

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
