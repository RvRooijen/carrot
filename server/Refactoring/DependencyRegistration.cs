using Ide.Server.Workspace;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp.Syntax;

namespace Ide.Server.Refactoring;

// Where a new service goes in the DI setup, found by structure: next to the registration of the class that will use
// it, or else next to the registration of one of that class's own dependencies. Same receiver, same lifetime.
public static class DependencyRegistration
{
    static readonly string[] Lifetimes = ["AddScoped", "AddTransient", "AddSingleton"];

    public sealed record Anchor(Document Document, ExpressionStatementSyntax Statement, string Receiver, string Lifetime);

    public static async Task<Anchor?> FindAsync(Solution solution, INamedTypeSymbol consumer, CancellationToken cancellationToken)
    {
        // By full name: the consumer may come from an earlier compilation of the solution than the registrations.
        var consumerName = consumer.ToDisplayString();
        var dependencies = consumer.InstanceConstructors
            .SelectMany(c => c.Parameters)
            .Select(p => p.Type.ToDisplayString())
            .ToHashSet();

        Anchor? byDependency = null;
        foreach (var document in solution.Projects.SelectMany(p => p.Documents))
        {
            if (document.FilePath == null || ProjectFiles.IsBuildOutput(document.FilePath))
                continue;

            var text = await document.GetTextAsync(cancellationToken);
            if (!Lifetimes.Any(l => text.ToString().Contains(l)))
                continue;

            var root = await document.GetSyntaxRootAsync(cancellationToken);
            var model = await document.GetSemanticModelAsync(cancellationToken);
            foreach (var invocation in root!.DescendantNodes().OfType<InvocationExpressionSyntax>())
            {
                if (invocation.Parent is not ExpressionStatementSyntax statement
                    || invocation.Expression is not MemberAccessExpressionSyntax { Name: GenericNameSyntax generic } access
                    || !Lifetimes.Contains(generic.Identifier.Text)
                    || model!.GetSymbolInfo(invocation, cancellationToken).Symbol is not IMethodSymbol method
                    || !IsServiceCollection(method))
                    continue;

                var types = method.TypeArguments;
                var anchor = new Anchor(document, statement, access.Expression.ToString(), generic.Identifier.Text);
                if (types.Any(t => t.ToDisplayString() == consumerName))
                    return anchor;
                if (byDependency == null && types.Length > 0 && dependencies.Contains(types[0].ToDisplayString()))
                    byDependency = anchor;
            }
        }

        return byDependency;
    }

    static bool IsServiceCollection(IMethodSymbol method)
    {
        var extended = method.ReducedFrom ?? method;
        return extended.Parameters.Length > 0
            && extended.Parameters[0].Type.ToDisplayString() == "Microsoft.Extensions.DependencyInjection.IServiceCollection";
    }
}
