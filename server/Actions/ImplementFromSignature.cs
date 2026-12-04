using System.Text.RegularExpressions;
using Ide.Server.Claude;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Formatting;

namespace Ide.Server.Actions;

public static partial class ImplementFromSignature
{
    const string SystemPrompt = """
        You implement one C# method from its contract.

        You get the file that declares the method and the contracts of the types it works with (declarations without method bodies). Write the body of the given method.

        Rules:
        - Reply with exactly one ```csharp code block containing only the method body, starting with { and ending with }.
        - Do not change the signature and do not add members, usings or other code outside the body.
        - Only use members that exist in the given code or in the .NET base class library.
        - No comments that explain what you did.
        """;

    public static bool AppliesTo(ISymbol symbol) =>
        symbol is IMethodSymbol { MethodKind: MethodKind.Ordinary, IsAbstract: false, IsExtern: false } method
        && method.DeclaringSyntaxReferences.Length > 0;

    public static async Task<ActionResult> RunAsync(ActionContext context, CancellationToken cancellationToken)
    {
        var method = (IMethodSymbol)context.Symbol;
        var document = context.Document;
        var tree = await document.GetSyntaxTreeAsync(cancellationToken);

        var declaration = method.DeclaringSyntaxReferences
            .Where(r => r.SyntaxTree == tree)
            .Select(r => r.GetSyntax(cancellationToken))
            .OfType<MethodDeclarationSyntax>()
            .FirstOrDefault();

        if (declaration == null)
            return new ActionResult(false, "Method is not declared in this file", []);

        var updated = await ImplementAsync(document, declaration, method, cancellationToken);
        if (updated == null)
            return new ActionResult(false, "Claude did not return a method body", []);

        return new ActionResult(true, $"Implemented {method.Name}", await Formatting.EditsAsync(updated, document, cancellationToken));
    }

    // Returns the document with the body filled in, or null when the reply held no usable body.
    public static async Task<Document?> ImplementAsync(Document document, MethodDeclarationSyntax declaration, IMethodSymbol method, CancellationToken cancellationToken)
    {
        var body = await RequestBodyAsync(document, method, cancellationToken);
        return body == null ? null : await ApplyBodyAsync(document, declaration, body, cancellationToken);
    }

    public static async Task<BlockSyntax?> RequestBodyAsync(Document document, IMethodSymbol method, CancellationToken cancellationToken)
    {
        var tree = await document.GetSyntaxTreeAsync(cancellationToken);
        var text = await document.GetTextAsync(cancellationToken);
        var contracts = Contracts.Collect(
            [method.ReturnType, .. method.Parameters.Select(p => p.Type), .. Contracts.SignatureTypes(method.ContainingType)],
            tree!);

        var prompt = $"""
            Implement the body of `{method.ToDisplayString(SymbolDisplayFormat.CSharpErrorMessageFormat)}`.

            File {Path.GetFileName(document.FilePath)}:
            ```csharp
            {text}
            ```
            """;

        if (contracts.Length > 0)
            prompt += $"""


                Contracts of the types it works with:
                ```csharp
                {contracts}
                ```
                """;

        var workingDirectory = Path.GetDirectoryName(document.Project.FilePath) ?? Path.GetTempPath();
        var reply = await ClaudeCli.RunAsync(SystemPrompt, prompt, workingDirectory, cancellationToken);
        return ParseBody(reply);
    }

    public static async Task<Document> ApplyBodyAsync(Document document, MethodDeclarationSyntax declaration, BlockSyntax body, CancellationToken cancellationToken)
    {
        var root = await document.GetSyntaxRootAsync(cancellationToken);
        var replacement = WithBody(declaration, body).WithAdditionalAnnotations(Formatter.Annotation);
        var updated = document.WithSyntaxRoot(root!.ReplaceNode(declaration, replacement));
        return await Formatting.FormatAnnotatedAsync(updated, cancellationToken);
    }

    static MethodDeclarationSyntax WithBody(MethodDeclarationSyntax declaration, BlockSyntax body)
    {
        if (declaration.Body != null)
            return declaration.WithBody(body
                .WithLeadingTrivia(declaration.Body.GetLeadingTrivia())
                .WithTrailingTrivia(declaration.Body.GetTrailingTrivia()));

        // Expression-bodied: the trivia after the ; moves to the closing brace.
        var trailing = declaration.SemicolonToken.TrailingTrivia;
        return declaration
            .WithExpressionBody(null)
            .WithSemicolonToken(default)
            .WithBody(body.WithTrailingTrivia(trailing));
    }

    // Takes the code block out of a reply, or a body as it is (one the person already saw in a preview).
    public static BlockSyntax? ParseBody(string reply)
    {
        var match = CodeBlock().Match(reply);
        var code = (match.Success ? match.Groups[1].Value : reply).Trim();
        if (code.Length == 0)
            return null;

        if (!code.StartsWith('{'))
            code = "{\n" + code + "\n}";

        return SyntaxFactory.ParseStatement(code) as BlockSyntax;
    }

    [GeneratedRegex(@"```(?:csharp|cs|c#)?[ \t]*\r?\n(.*?)```", RegexOptions.Singleline)]
    private static partial Regex CodeBlock();
}
