using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp.Syntax;

namespace Ide.Server.Refactoring;

// A name used as if it were an injected dependency that does not exist yet: `_exporterFactory.Create(format)`.
public sealed record DependencyTarget(
    string Name,
    TypeDeclarationSyntax Type,
    IReadOnlyList<IdentifierNameSyntax> Usages)
{
    // IExporterFactory for _exporterFactory.
    public string SuggestedInterface => "I" + char.ToUpperInvariant(Bare[0]) + Bare[1..];

    // The name without its underscore, as a constructor parameter.
    public string Bare => Name.TrimStart('_');

    public static async Task<DependencyTarget?> FindAsync(Document document, int offset, CancellationToken cancellationToken)
    {
        var root = await document.GetSyntaxRootAsync(cancellationToken);
        var model = await document.GetSemanticModelAsync(cancellationToken);
        if (root == null || model == null)
            return null;

        foreach (var position in new[] { offset, offset - 1 })
        {
            if (position < 0 || position >= root.FullSpan.End)
                continue;

            if (root.FindToken(position).Parent is not IdentifierNameSyntax name || !IsUnresolvedReceiver(name, model))
                continue;

            var type = name.FirstAncestorOrSelf<TypeDeclarationSyntax>();
            if (type is not (ClassDeclarationSyntax or RecordDeclarationSyntax) || name.Identifier.Text.TrimStart('_').Length == 0)
                return null;

            var usages = type.DescendantNodes()
                .OfType<IdentifierNameSyntax>()
                .Where(n => n.Identifier.Text == name.Identifier.Text && IsUnresolvedReceiver(n, model))
                .ToList();
            return new DependencyTarget(name.Identifier.Text, type, usages);
        }

        return null;
    }

    // Not bound to anything, and something is called or read on it.
    static bool IsUnresolvedReceiver(IdentifierNameSyntax name, SemanticModel model) =>
        name.Parent is MemberAccessExpressionSyntax access
        && access.Expression == name
        && model.GetSymbolInfo(name).Symbol == null
        && model.GetSymbolInfo(name).CandidateSymbols.IsEmpty;
}
