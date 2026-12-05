using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp.Syntax;

namespace Ide.Server.Views;

// Types and members of the solution by the names views use: full type names with dots ("Namespace.Outer.Inner")
// or as the runtime writes them ("Namespace.Outer+Inner").
public static class Symbols
{
    public sealed record FoundType(Project Project, INamedTypeSymbol Type)
    {
        // As the runtime and the rewritten build name it.
        public string MetadataName => Metadata(Type);
    }

    public static async Task<FoundType?> FindTypeAsync(Solution solution, string name, CancellationToken cancellationToken)
    {
        foreach (var project in solution.Projects)
        {
            if (await project.GetCompilationAsync(cancellationToken) is not { } compilation)
                continue;
            foreach (var candidate in Candidates(name))
            {
                if (compilation.GetTypeByMetadataName(candidate) is { } type
                    && SymbolEqualityComparer.Default.Equals(type.ContainingAssembly, compilation.Assembly))
                    return new FoundType(project, type);
            }
        }
        return null;
    }

    // A method by that name that the IDE can trace.
    public static async Task<bool> HasMethodAsync(Solution solution, string type, string member, CancellationToken cancellationToken) =>
        await FindTypeAsync(solution, type, cancellationToken) is { } found
        && found.Type.GetMembers(member).OfType<IMethodSymbol>().Any(m => m.MethodKind == MethodKind.Ordinary);

    // "Namespace.Type" or "Namespace.Type.Member": the type, and the member when there is one.
    public static async Task<(FoundType Type, string? Member)?> ResolveWithinAsync(Solution solution, string within, CancellationToken cancellationToken)
    {
        if (await FindTypeAsync(solution, within, cancellationToken) is { } type)
            return (type, null);
        var cut = within.LastIndexOf('.');
        if (cut > 0 && await FindTypeAsync(solution, within[..cut], cancellationToken) is { } owner
            && owner.Type.GetMembers(within[(cut + 1)..]).OfType<IMethodSymbol>().Any())
            return (owner, within[(cut + 1)..]);
        return null;
    }

    // Where to go for reveal: the member (or the type), and within it the first line containing `find`.
    public static async Task<(string Path, int Offset)?> LocateAsync(Solution solution, string type, string? member, string? find, CancellationToken cancellationToken)
    {
        if (await FindTypeAsync(solution, type, cancellationToken) is not { } found)
            return null;
        ISymbol symbol = found.Type;
        if (member != null && found.Type.GetMembers(member).FirstOrDefault(m => m.Locations.Any(l => l.IsInSource)) is { } m)
            symbol = m;
        var reference = symbol.DeclaringSyntaxReferences.FirstOrDefault();
        if (reference == null || reference.SyntaxTree.FilePath is not { Length: > 0 } path)
            return null;

        var node = await reference.GetSyntaxAsync(cancellationToken);
        var offset = node switch
        {
            MemberDeclarationSyntax declaration => Identifier(declaration)?.SpanStart ?? node.SpanStart,
            _ => node.SpanStart,
        };
        if (!string.IsNullOrEmpty(find))
        {
            var text = node.ToFullString();
            var at = text.IndexOf(find, StringComparison.Ordinal);
            if (at >= 0)
                offset = node.FullSpan.Start + at;
        }
        return (path, offset);
    }

    static SyntaxToken? Identifier(MemberDeclarationSyntax declaration) => declaration switch
    {
        MethodDeclarationSyntax m => m.Identifier,
        BaseTypeDeclarationSyntax t => t.Identifier,
        PropertyDeclarationSyntax p => p.Identifier,
        _ => null,
    };

    public static string Metadata(INamedTypeSymbol type)
    {
        var name = type.MetadataName;
        for (var outer = type.ContainingType; outer != null; outer = outer.ContainingType)
            name = outer.MetadataName + "+" + name;
        var ns = type.ContainingNamespace;
        return ns == null || ns.IsGlobalNamespace ? name : ns.ToDisplayString() + "." + name;
    }

    // Namespace.Outer.Inner may be Namespace.Outer+Inner: try the dots from the right as nesting.
    static IEnumerable<string> Candidates(string name)
    {
        var normal = name.Replace('/', '+');
        yield return normal;
        var current = normal;
        for (var cut = current.LastIndexOf('.'); cut > 0; cut = current.LastIndexOf('.', cut - 1))
        {
            current = current[..cut] + "+" + current[(cut + 1)..];
            yield return current;
        }
    }
}
