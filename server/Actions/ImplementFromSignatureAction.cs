using Ide.Server.Implementation;
using Ide.Server.Roslyn;
using Ide.Server.Rpc;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp.Syntax;

namespace Ide.Server.Actions;

public sealed class ImplementFromSignatureAction(MethodImplementer implementer) : ISymbolAction
{
    public string Id => "implement-method";
    public string Title => "Implement from signature";

    public bool AppliesTo(ISymbol symbol) =>
        symbol is IMethodSymbol { MethodKind: MethodKind.Ordinary, IsAbstract: false, IsExtern: false } method
        && method.DeclaringSyntaxReferences.Length > 0;

    public async Task<ActionResult> RunAsync(Document document, ISymbol symbol, CancellationToken cancellationToken)
    {
        var method = (IMethodSymbol)symbol;
        var tree = await document.GetSyntaxTreeAsync(cancellationToken);

        var declaration = method.DeclaringSyntaxReferences
            .Where(r => r.SyntaxTree == tree)
            .Select(r => r.GetSyntax(cancellationToken))
            .OfType<MethodDeclarationSyntax>()
            .FirstOrDefault();

        if (declaration == null)
            return new ActionResult(false, "Method is not declared in this file", []);

        var body = await implementer.RequestBodyAsync(document, method, cancellationToken);
        if (body == null)
            return new ActionResult(false, "Claude did not return a method body", []);

        var updated = await MethodImplementer.ApplyBodyAsync(document, declaration, body, cancellationToken);
        return new ActionResult(true, $"Implemented {method.Name}", await Formatting.EditsAsync(updated, document, cancellationToken));
    }
}
