using Ide.Server.Actions;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis;

namespace Ide.Server.Rpc.Endpoints;

// The symbol under the cursor and its Alt+Enter actions.
public sealed class EditorEndpoints(SymbolLocator locator, IEnumerable<ISymbolAction> actions) : IRpcEndpoint
{
    public async Task<SymbolInfo?> GetSymbolAt(PositionRequest request)
    {
        if (await locator.SymbolAtAsync(request.Path, request.Offset) is not var (_, symbol, span))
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
        if (await locator.SymbolAtAsync(request.Path, request.Offset) is not var (_, symbol, _))
            return [];

        return actions.Where(a => a.AppliesTo(symbol)).Select(a => new ActionInfo(a.Id, a.Title)).ToList();
    }

    public async Task<ActionResult> RunAction(RunActionRequest request)
    {
        var action = actions.FirstOrDefault(a => a.Id == request.ActionId);
        var found = await locator.SymbolAtAsync(request.Path, request.Offset);

        if (action == null || found is not var (document, symbol, _) || !action.AppliesTo(symbol))
            return new ActionResult(false, "Action does not apply here", []);

        try
        {
            return await action.RunAsync(document, symbol, CancellationToken.None);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            return new ActionResult(false, $"{action.Title} failed: {e.Message}", []);
        }
    }

    static string DescribeKind(ISymbol symbol) => symbol switch
    {
        INamedTypeSymbol type => type.TypeKind.ToString(),
        IMethodSymbol method => method.MethodKind == MethodKind.Ordinary ? "Method" : method.MethodKind.ToString(),
        _ => symbol.Kind.ToString(),
    };
}
