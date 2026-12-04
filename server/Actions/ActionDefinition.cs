using Microsoft.CodeAnalysis;

namespace Ide.Server.Actions;

public record ActionContext(Document Document, ISymbol Symbol);

public record ActionDefinition(
    string Id,
    string Title,
    Func<ISymbol, bool> AppliesTo,
    Func<ActionContext, CancellationToken, Task<ActionResult>>? Run = null);
