using Microsoft.CodeAnalysis;

namespace Ide.Server.Actions;

// The Generate menu (Alt+Insert): what can be added to the type the cursor is in.
// Each entry has its own dialog in the app, keyed by id.
public static class GenerateRegistry
{
    public static readonly IReadOnlyList<(string Id, string Title, Func<INamedTypeSymbol, bool> AppliesTo)> All =
    [
        ("method", "Method", t => t.TypeKind is TypeKind.Class or TypeKind.Struct),
    ];
}
