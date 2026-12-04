using Ide.Server.Rpc;
using Microsoft.CodeAnalysis;

namespace Ide.Server.Actions;

// One entry in the Alt+Enter menu. The set is fixed; which ones show depends on the symbol.
public interface ISymbolAction
{
    string Id { get; }
    string Title { get; }
    bool AppliesTo(ISymbol symbol);
    Task<ActionResult> RunAsync(Document document, ISymbol symbol, CancellationToken cancellationToken);
}
