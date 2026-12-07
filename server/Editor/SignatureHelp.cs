using System.Text;
using Ide.Server.Rpc;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp.Syntax;

namespace Ide.Server.Editor;

// Parameter hints while typing a call: the overloads of the method or constructor, the one that fits the
// arguments so far, and the parameter the cursor is at.
public static class SignatureHelp
{
    static readonly SymbolDisplayFormat TypeFormat = SymbolDisplayFormat.MinimallyQualifiedFormat;

    public static Task<SignatureHelpResult?> AtAsync(Document document, int offset, CancellationToken cancellationToken) =>
        AtAsync(document, offset, _ => true, cancellationToken);

    // isWritten: for generated code, whether a ( is the person's own.
    public static async Task<SignatureHelpResult?> AtAsync(Document document, int offset, Func<SyntaxToken, bool> isWritten, CancellationToken cancellationToken)
    {
        var root = await document.GetSyntaxRootAsync(cancellationToken);
        var model = await document.GetSemanticModelAsync(cancellationToken);
        if (root == null || model == null || offset == 0)
            return null;

        var token = root.FindToken(Math.Min(offset, root.FullSpan.End - 1));
        if (token.SpanStart >= offset)
            token = token.GetPreviousToken();

        // The innermost argument list the cursor is inside of: after its ( and before its ).
        var arguments = token.Parent?.AncestorsAndSelf().OfType<ArgumentListSyntax>()
            .FirstOrDefault(a => a.OpenParenToken.Span.End <= offset && (a.CloseParenToken.IsMissing || offset <= a.CloseParenToken.SpanStart)
                && isWritten(a.OpenParenToken));
        if (arguments == null)
            return null;

        var methods = Candidates(arguments, model, cancellationToken)
            .Where(m => model.IsAccessible(offset, m))
            .Distinct(SymbolEqualityComparer.Default)
            .Cast<IMethodSymbol>()
            .OrderBy(m => m.Parameters.Length)
            .ToList();
        if (methods.Count == 0)
            return null;

        var argumentIndex = arguments.Arguments.GetSeparators().Count(separator => separator.SpanStart < offset);
        var bound = arguments.Parent == null ? null : model.GetSymbolInfo(arguments.Parent, cancellationToken).Symbol as IMethodSymbol;
        var active = bound != null && methods.FindIndex(m => SymbolEqualityComparer.Default.Equals(m, bound.OriginalDefinition) || SymbolEqualityComparer.Default.Equals(m, bound)) is >= 0 and var found
            ? found
            : BestFit(methods, arguments, argumentIndex, model, cancellationToken);

        var signatures = methods.Select(m => Signature(m, model, offset)).ToList();
        var parameterCount = methods[active].Parameters.Length;
        var activeParameter = parameterCount == 0 ? 0 : Math.Min(argumentIndex, parameterCount - 1);
        return new SignatureHelpResult(signatures, active, activeParameter);
    }

    // While the call is incomplete nothing is bound yet: take the overload the arguments typed so far fit best,
    // among those with room for the argument at the cursor, the shortest first.
    static int BestFit(List<IMethodSymbol> methods, ArgumentListSyntax arguments, int argumentIndex, SemanticModel model, CancellationToken cancellationToken)
    {
        var typed = arguments.Arguments
            .Take(argumentIndex)
            .Select(a => model.GetTypeInfo(a.Expression, cancellationToken).Type)
            .ToList();

        int Score(IMethodSymbol method)
        {
            var hasRoom = method.Parameters.Length > argumentIndex || method.Parameters.LastOrDefault()?.IsParams == true;
            if (!hasRoom)
                return -1;
            var score = 0;
            for (var i = 0; i < typed.Count; i++)
            {
                var parameter = i < method.Parameters.Length ? method.Parameters[i] : method.Parameters[^1];
                var type = parameter.IsParams && parameter.Type is IArrayTypeSymbol array && i >= method.Parameters.Length - 1 ? array.ElementType : parameter.Type;
                if (typed[i] != null && model.Compilation.ClassifyCommonConversion(typed[i]!, type).IsImplicit)
                    score += SymbolEqualityComparer.Default.Equals(typed[i], type) ? 2 : 1;
            }
            return score;
        }

        var best = 0;
        for (var i = 1; i < methods.Count; i++)
        {
            if (Score(methods[i]) > Score(methods[best]))
                best = i;
        }
        return best;
    }

    static IEnumerable<IMethodSymbol> Candidates(ArgumentListSyntax arguments, SemanticModel model, CancellationToken cancellationToken) => arguments.Parent switch
    {
        InvocationExpressionSyntax invocation => model.GetMemberGroup(invocation.Expression, cancellationToken).OfType<IMethodSymbol>(),
        BaseObjectCreationExpressionSyntax creation => (model.GetTypeInfo(creation, cancellationToken).Type as INamedTypeSymbol)?.InstanceConstructors ?? [],
        ConstructorInitializerSyntax initializer => model.GetMemberGroup(initializer, cancellationToken).OfType<IMethodSymbol>(),
        PrimaryConstructorBaseTypeSyntax baseType => (model.GetTypeInfo(baseType.Type, cancellationToken).Type as INamedTypeSymbol)?.InstanceConstructors ?? [],
        _ => [],
    };

    // `bool OrderService.IsPaid(int id)`, with where each parameter is in that text.
    static SignatureEntry Signature(IMethodSymbol method, SemanticModel model, int position)
    {
        var label = new StringBuilder();
        if (method.MethodKind == MethodKind.Constructor)
            label.Append(method.ContainingType.ToMinimalDisplayString(model, position, TypeFormat));
        else
            label.Append(method.ReturnType.ToMinimalDisplayString(model, position, TypeFormat)).Append(' ')
                .Append(method.ContainingType.ToMinimalDisplayString(model, position, TypeFormat)).Append('.').Append(method.Name);
        label.Append('(');

        var parameters = new List<SignatureParameter>();
        for (var i = 0; i < method.Parameters.Length; i++)
        {
            if (i > 0)
                label.Append(", ");
            var parameter = method.Parameters[i];
            var start = label.Length;
            label.Append(parameter.ToMinimalDisplayString(model, position, SymbolDisplayFormat.MinimallyQualifiedFormat
                .WithParameterOptions(SymbolDisplayParameterOptions.IncludeType | SymbolDisplayParameterOptions.IncludeName
                    | SymbolDisplayParameterOptions.IncludeDefaultValue | SymbolDisplayParameterOptions.IncludeParamsRefOut)));
            parameters.Add(new SignatureParameter(start, label.Length, Hover.ParameterDocumentation(method, parameter.Name)));
        }
        label.Append(')');

        return new SignatureEntry(label.ToString(), Hover.Summary(method), parameters);
    }
}
