using Microsoft.CodeAnalysis;

namespace Ide.Server.Actions;

// Fixed set of actions, filtered per symbol. Entries without Run are placeholders.
public static class ActionRegistry
{
    public static readonly IReadOnlyList<ActionDefinition> All =
    [
        new("implement-method", "Implement from signature", ImplementFromSignature.AppliesTo, ImplementFromSignature.RunAsync),
        new("generate-tests", "Generate unit tests", s => s is IMethodSymbol { MethodKind: MethodKind.Ordinary } or INamedTypeSymbol { TypeKind: TypeKind.Class }),
        new("implement-interface", "Create implementation", s => s is INamedTypeSymbol { TypeKind: TypeKind.Interface }),
        new("extract-interface", "Extract interface", s => s is INamedTypeSymbol { TypeKind: TypeKind.Class }),
    ];

    public static IEnumerable<ActionDefinition> For(ISymbol symbol) => All.Where(a => a.AppliesTo(symbol));

    public static ActionDefinition? Find(string id) => All.FirstOrDefault(a => a.Id == id);
}
