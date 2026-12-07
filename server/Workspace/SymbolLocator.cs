using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.FindSymbols;
using Microsoft.CodeAnalysis.Text;

namespace Ide.Server.Workspace;

// What the cursor is on: the symbol under it, or the type it is inside.
public sealed class SymbolLocator(WorkspaceState workspace)
{
    public async Task<(Document Document, ISymbol Symbol, TextSpan Span)?> SymbolAtAsync(string path, int offset)
    {
        var document = workspace.TryGetDocument(path);
        return document == null ? null : await SymbolInAsync(document, offset);
    }

    public static async Task<(Document Document, ISymbol Symbol, TextSpan Span)?> SymbolInAsync(Document document, int offset)
    {
        var root = await document.GetSyntaxRootAsync();
        if (root == null)
            return null;

        // Cursor right after an identifier should still count as being on it.
        foreach (var position in new[] { offset, offset - 1 })
        {
            if (position < 0 || position >= root.FullSpan.End)
                continue;

            var token = root.FindToken(position);
            if (!token.Span.Contains(position))
                continue;

            var symbol = await SymbolFinder.FindSymbolAtPositionAsync(document, position);
            if (symbol != null)
                return (document, symbol, token.Span);
        }

        return null;
    }

    public async Task<(Document Document, TypeDeclarationSyntax Type)?> TypeAtAsync(string path, int offset)
    {
        var document = workspace.TryGetDocument(path);
        var root = document == null ? null : await document.GetSyntaxRootAsync();
        if (document == null || root == null)
            return null;

        var token = root.FindToken(Math.Clamp(offset, 0, root.FullSpan.End));
        var type = token.Parent?.AncestorsAndSelf().OfType<TypeDeclarationSyntax>().FirstOrDefault();
        return type == null ? null : (document, type);
    }
}
