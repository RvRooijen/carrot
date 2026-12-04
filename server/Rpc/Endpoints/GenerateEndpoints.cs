using Ide.Server.Common;
using Ide.Server.Generate;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis;

namespace Ide.Server.Rpc.Endpoints;

// Alt+Insert: what can be added to the type at the cursor, and the Generate Method dialog.
public sealed class GenerateEndpoints(WorkspaceState workspace, SymbolLocator locator, MethodGenerator generator, UserRequests requests) : IRpcEndpoint
{
    // One preview at a time: a newer signature cancels the Claude call for the older one.
    readonly LatestOnly previews = new();

    public async Task<GenerateMenu?> GetGenerateActions(PositionRequest request)
    {
        if (await locator.TypeAtAsync(request.Path, request.Offset) is not var (document, type))
            return null;

        var model = await document.GetSemanticModelAsync();
        if (model!.GetDeclaredSymbol(type) is not INamedTypeSymbol symbol)
            return null;

        var items = GenerateItems.All
            .Where(a => a.AppliesTo(symbol))
            .Select(a => new ActionInfo(a.Id, a.Title))
            .ToList();

        return new GenerateMenu(symbol.Name, items);
    }

    public Task<IReadOnlyList<string>> GetTypeNames(PositionRequest request) =>
        TypeLookup.NamesAsync(workspace.GetDocument(request.Path), request.Offset, CancellationToken.None);

    public Task<IReadOnlyList<bool>> ValidateTypes(ValidateTypesRequest request) =>
        TypeLookup.ValidateAsync(workspace.GetDocument(request.Path), request.Offset, request.Types, CancellationToken.None);

    public async Task<ActionResult> GenerateMethod(GenerateMethodRequest request)
    {
        if (await locator.TypeAtAsync(request.Path, request.Offset) is not var (document, type))
            return new ActionResult(false, "Cursor is not inside a type", []);

        try
        {
            return await generator.RunAsync(document, type, request, requests.Next());
        }
        catch (OperationCanceledException)
        {
            return new ActionResult(false, "Cancelled", []);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            return new ActionResult(false, $"Generate method failed: {e.Message}", []);
        }
    }

    public async Task<MethodPreview> PreviewMethod(GenerateMethodRequest request)
    {
        var cancellationToken = previews.Next();

        if (await locator.TypeAtAsync(request.Path, request.Offset) is not var (document, type))
            return new MethodPreview(false, "Cursor is not inside a type", null, null);

        try
        {
            return await generator.PreviewAsync(document, type, request, cancellationToken);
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

    public void CancelPreview(object? request = null) => previews.Cancel();
}
