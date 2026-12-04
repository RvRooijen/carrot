using Ide.Server.Rpc;
using Microsoft.CodeAnalysis;

namespace Ide.Server.Actions;

// Shows in the menu but does nothing yet, so the menu already has its intended shape.
public sealed class PlaceholderAction(string id, string title, Func<ISymbol, bool> appliesTo) : ISymbolAction
{
    public string Id => id;
    public string Title => title;
    public bool AppliesTo(ISymbol symbol) => appliesTo(symbol);

    public Task<ActionResult> RunAsync(Document document, ISymbol symbol, CancellationToken cancellationToken) =>
        Task.FromResult(new ActionResult(false, $"Not implemented yet: {title} on {symbol.Name}", []));
}
