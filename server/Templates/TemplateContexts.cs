using Ide.Server.Rpc;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp.Syntax;

namespace Ide.Server.Templates;

// Where a live template may go: `prop` and `ctor` between the members of a type, `foreach` and `if` among
// statements. The templates themselves live in the app; this only tells which ones fit at the cursor.
public static class TemplateContexts
{
    public static async Task<TemplateContext> AtAsync(Document document, int offset, CancellationToken cancellationToken)
    {
        var root = await document.GetSyntaxRootAsync(cancellationToken);
        if (root == null || offset == 0)
            return new TemplateContext("none", null);

        // The token the abbreviation is, or the one right before the cursor.
        var token = root.FindToken(Math.Max(0, offset - 1));
        var type = token.Parent?.AncestorsAndSelf().OfType<TypeDeclarationSyntax>().FirstOrDefault();

        foreach (var node in token.Parent?.AncestorsAndSelf() ?? [])
        {
            switch (node)
            {
                case BlockSyntax:
                case ArrowExpressionClauseSyntax:
                    return new TemplateContext(node is BlockSyntax ? "statement" : "none", type?.Identifier.Text);
                case GlobalStatementSyntax:
                    return new TemplateContext("statement", null);
                case TypeDeclarationSyntax declaration when declaration.OpenBraceToken.Span.End <= offset
                    && (declaration.CloseBraceToken.IsMissing || offset <= declaration.CloseBraceToken.SpanStart):
                    return new TemplateContext("member", declaration.Identifier.Text);
            }
        }
        return new TemplateContext("none", null);
    }
}
