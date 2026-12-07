using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Ide.Server.Rpc;

namespace Ide.Server.Refactoring;

// Move to file: a type typed somewhere in another file goes to a file of its own name next to it, with the same
// usings (those it does not use left out) and namespace.
public sealed class MoveToFile(Proposals proposals)
{
    public static string? Target(Document document, ISymbol symbol)
    {
        if (symbol is not INamedTypeSymbol { ContainingType: null } type || document.FilePath == null)
            return null;
        if (!type.DeclaringSyntaxReferences.Any(r => r.SyntaxTree.FilePath == document.FilePath))
            return null;

        var path = Path.Combine(Path.GetDirectoryName(document.FilePath)!, type.Name + ".cs");
        if (File.Exists(path) || string.Equals(path, document.FilePath, StringComparison.OrdinalIgnoreCase))
            return null;
        return path;
    }

    public async Task<ChangeProposal> ProposeAsync(Document document, ISymbol symbol, CancellationToken cancellationToken)
    {
        if (Target(document, symbol) is not { } path)
            return Proposals.Refused("Only a top-level type, to a file that does not exist yet");

        var root = (await document.GetSyntaxRootAsync(cancellationToken))!;
        var declaration = root.DescendantNodes()
            .OfType<BaseTypeDeclarationSyntax>()
            .FirstOrDefault(t => t.Identifier.Text == symbol.Name && t.Parent is BaseNamespaceDeclarationSyntax or CompilationUnitSyntax);
        if (declaration == null)
            return Proposals.Refused($"{symbol.Name} is not declared in this file");

        // The new file: this file without the other types and anything else at the top level.
        var others = root.DescendantNodes()
            .OfType<MemberDeclarationSyntax>()
            .Where(m => m != declaration && m is not BaseNamespaceDeclarationSyntax && m.Parent is BaseNamespaceDeclarationSyntax or CompilationUnitSyntax)
            .ToList();
        var moved = root.RemoveNodes(others, SyntaxRemoveOptions.KeepNoTrivia)!;
        var emptyNamespaces = moved.DescendantNodes().OfType<BaseNamespaceDeclarationSyntax>()
            .Where(n => !n.DescendantNodes().OfType<BaseTypeDeclarationSyntax>().Any())
            .ToList();
        moved = moved.RemoveNodes(emptyNamespaces, SyntaxRemoveOptions.KeepNoTrivia)!;

        var before = document.Project.Solution;
        var newDocument = document.Project.AddDocument(Path.GetFileName(path), moved, document.Folders, path);
        newDocument = await RemoveUnusedUsingsAsync(newDocument, cancellationToken);

        var remaining = root.RemoveNode(declaration, SyntaxRemoveOptions.KeepNoTrivia)!;
        var after = newDocument.Project.Solution.WithDocumentSyntaxRoot(document.Id, remaining);
        return await proposals.ProposeAsync(before, after, document.Id, $"Moved {symbol.Name} to {Path.GetFileName(path)}", null, [], cancellationToken);
    }

    // The compiler marks a using that nothing needs (CS8019).
    public static async Task<Document> RemoveUnusedUsingsAsync(Document document, CancellationToken cancellationToken)
    {
        var model = (await document.GetSemanticModelAsync(cancellationToken))!;
        var root = (await document.GetSyntaxRootAsync(cancellationToken))!;
        var unused = model.GetDiagnostics(cancellationToken: cancellationToken)
            .Where(d => d.Id == "CS8019")
            .Select(d => root.FindNode(d.Location.SourceSpan))
            .Select(n => n.FirstAncestorOrSelf<UsingDirectiveSyntax>())
            .OfType<UsingDirectiveSyntax>()
            .Distinct()
            .ToList();
        return unused.Count == 0 ? document : document.WithSyntaxRoot(root.RemoveNodes(unused, SyntaxRemoveOptions.KeepNoTrivia)!);
    }
}
