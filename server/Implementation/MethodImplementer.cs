using System.Text.RegularExpressions;
using Ide.Server.Claude;
using Ide.Server.Roslyn;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Formatting;

namespace Ide.Server.Implementation;

// Asks Claude for the body of a method from its contract, and puts a body into a method declaration.
public sealed partial class MethodImplementer(ClaudeCli claude)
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

    public async Task<BlockSyntax?> RequestBodyAsync(Document document, IMethodSymbol method, CancellationToken cancellationToken)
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
        var reply = await claude.RunAsync(SystemPrompt, prompt, workingDirectory, cancellationToken);
        return ParseBody(reply);
    }

    public static async Task<Document> ApplyBodyAsync(Document document, MethodDeclarationSyntax declaration, BlockSyntax body, CancellationToken cancellationToken)
    {
        var root = await document.GetSyntaxRootAsync(cancellationToken);
        var replacement = WithBody(declaration, body).WithAdditionalAnnotations(Formatter.Annotation);
        var updated = document.WithSyntaxRoot(root!.ReplaceNode(declaration, replacement));
        return await Formatting.FormatAnnotatedAsync(updated, cancellationToken);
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

    [GeneratedRegex(@"```(?:csharp|cs|c#)?[ \t]*\r?\n(.*?)```", RegexOptions.Singleline)]
    private static partial Regex CodeBlock();
}
