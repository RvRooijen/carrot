using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;

namespace Ide.Server.Actions;

// The contracts of the types a symbol works with: their declarations from the solution, without method bodies.
public static class Contracts
{
    const int MaxTypes = 20;

    public static string Collect(IEnumerable<ITypeSymbol> roots, SyntaxTree alreadyShown)
    {
        var seen = new HashSet<INamedTypeSymbol>(SymbolEqualityComparer.Default);
        var found = new List<INamedTypeSymbol>();
        var frontier = roots.SelectMany(Unwrap).ToList();

        // Two levels: the types themselves, and the types in their signatures.
        for (var depth = 0; depth < 2 && found.Count < MaxTypes; depth++)
        {
            var next = new List<INamedTypeSymbol>();
            foreach (var type in frontier)
            {
                if (!seen.Add(type) || !type.Locations.Any(l => l.IsInSource))
                    continue;

                found.Add(type);
                next.AddRange(SignatureTypes(type).SelectMany(Unwrap));
                if (found.Count >= MaxTypes)
                    break;
            }
            frontier = next;
        }

        var declarations = found
            .SelectMany(t => t.DeclaringSyntaxReferences)
            .Where(r => r.SyntaxTree != alreadyShown)
            .Select(r => r.GetSyntax())
            .Where(n => n.Parent is not TypeDeclarationSyntax)
            .Distinct()
            .Select(Strip);

        return string.Join("\n\n", declarations);
    }

    public static IEnumerable<ITypeSymbol> SignatureTypes(INamedTypeSymbol type)
    {
        if (type.BaseType != null)
            yield return type.BaseType;

        foreach (var i in type.Interfaces)
            yield return i;

        foreach (var member in type.GetMembers())
        {
            switch (member)
            {
                case IFieldSymbol f:
                    yield return f.Type;
                    break;
                case IPropertySymbol p:
                    yield return p.Type;
                    break;
                case IMethodSymbol m when m.MethodKind is MethodKind.Ordinary or MethodKind.Constructor:
                    yield return m.ReturnType;
                    foreach (var parameter in m.Parameters)
                        yield return parameter.Type;
                    break;
            }
        }
    }

    public static IEnumerable<INamedTypeSymbol> Unwrap(ITypeSymbol type)
    {
        switch (type)
        {
            case IArrayTypeSymbol array:
                foreach (var t in Unwrap(array.ElementType))
                    yield return t;
                break;
            case INamedTypeSymbol named:
                yield return named.OriginalDefinition;
                foreach (var argument in named.TypeArguments)
                foreach (var t in Unwrap(argument))
                    yield return t;
                break;
        }
    }

    static string Strip(SyntaxNode declaration)
    {
        var stripped = new BodyStripper().Visit(declaration)!.NormalizeWhitespace();
        var ns = declaration.Ancestors().OfType<BaseNamespaceDeclarationSyntax>().FirstOrDefault();
        return ns == null ? stripped.ToFullString() : $"// namespace {ns.Name}\n{stripped.ToFullString()}";
    }

    sealed class BodyStripper : CSharpSyntaxRewriter
    {
        static readonly SyntaxToken Semicolon = SyntaxFactory.Token(SyntaxKind.SemicolonToken);

        public override SyntaxNode? VisitMethodDeclaration(MethodDeclarationSyntax node) =>
            node.Body == null && node.ExpressionBody == null ? node : node.WithBody(null).WithExpressionBody(null).WithSemicolonToken(Semicolon);

        public override SyntaxNode? VisitConstructorDeclaration(ConstructorDeclarationSyntax node) =>
            node.WithBody(null).WithExpressionBody(null).WithInitializer(null).WithSemicolonToken(Semicolon);

        public override SyntaxNode? VisitOperatorDeclaration(OperatorDeclarationSyntax node) =>
            node.WithBody(null).WithExpressionBody(null).WithSemicolonToken(Semicolon);

        public override SyntaxNode? VisitConversionOperatorDeclaration(ConversionOperatorDeclarationSyntax node) =>
            node.WithBody(null).WithExpressionBody(null).WithSemicolonToken(Semicolon);

        public override SyntaxNode? VisitDestructorDeclaration(DestructorDeclarationSyntax node) => null;

        public override SyntaxNode? VisitAccessorDeclaration(AccessorDeclarationSyntax node) =>
            node.Body == null && node.ExpressionBody == null ? node : node.WithBody(null).WithExpressionBody(null).WithSemicolonToken(Semicolon);
    }
}
