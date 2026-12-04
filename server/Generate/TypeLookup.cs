using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;

namespace Ide.Server.Generate;

// Which types can be used at a position: for suggestions in the dialog and to refuse types that do not exist.
public static class TypeLookup
{
    static readonly string[] Keywords =
    [
        "void", "bool", "byte", "sbyte", "char", "decimal", "double", "float",
        "int", "uint", "long", "ulong", "short", "ushort", "nint", "nuint", "object", "string", "dynamic",
    ];

    public static async Task<IReadOnlyList<string>> NamesAsync(Document document, int offset, CancellationToken cancellationToken)
    {
        var model = await document.GetSemanticModelAsync(cancellationToken);
        var types = model!.LookupNamespacesAndTypes(offset)
            .OfType<INamedTypeSymbol>()
            .Where(t => !t.IsImplicitlyDeclared && t.CanBeReferencedByName)
            .Select(t => t.ToDisplayString(SymbolDisplayFormat.MinimallyQualifiedFormat));

        return Keywords.Concat(types.Order()).Distinct().ToList();
    }

    public static async Task<IReadOnlyList<bool>> ValidateAsync(Document document, int offset, IReadOnlyList<string> types, CancellationToken cancellationToken)
    {
        var model = await document.GetSemanticModelAsync(cancellationToken);
        return types.Select(t => IsKnown(model!, offset, t)).ToList();
    }

    static bool IsKnown(SemanticModel model, int offset, string type)
    {
        if (string.IsNullOrWhiteSpace(type))
            return false;

        var syntax = SyntaxFactory.ParseTypeName(type);
        if (syntax.ContainsDiagnostics || syntax.ToString() != type.Trim())
            return false;

        // Every part has to bind, also the type arguments in List<Foo>.
        foreach (var part in syntax.DescendantNodesAndSelf().OfType<TypeSyntax>())
        {
            if (part is OmittedTypeArgumentSyntax)
                return false;

            var info = model.GetSpeculativeTypeInfo(offset, part, SpeculativeBindingOption.BindAsTypeOrNamespace);
            if (info.Type is null or IErrorTypeSymbol)
                return false;
        }

        return true;
    }
}
