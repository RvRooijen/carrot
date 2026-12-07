using System.Text;
using System.Text.RegularExpressions;
using Ide.Server.Rpc;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Text;

namespace Ide.Server.Refactoring;

// Moves the @code block of Page.razor to a partial class in Page.razor.cs. The namespace, type parameters and usings
// come from the class the Razor generator makes of the file, so @namespace, @typeparam and _Imports.razor count.
public sealed partial class MoveCodeBehind(WorkspaceState workspace)
{
    // Start is the @, Open and Close are the braces.
    public sealed record CodeBlock(int Start, int Open, int Close);

    // null unless the offset is on `@code {` and there is no code-behind file yet.
    public static string? Target(string path, string text, int offset) =>
        path.EndsWith(".razor", StringComparison.OrdinalIgnoreCase) && BlockAt(text, offset) != null && !File.Exists(path + ".cs")
            ? path + ".cs"
            : null;

    public static CodeBlock? BlockAt(string text, int offset)
    {
        var match = CodeDirective().Matches(text).FirstOrDefault(m => m.Index <= offset && offset <= m.Index + m.Length);
        if (match == null)
            return null;

        // The C# parser finds the closing brace, as braces in strings and comments do not count.
        const string header = "class C";
        var open = match.Index + match.Length - 1;
        var parsed = SyntaxFactory.ParseMemberDeclaration(header + text[open..], consumeFullText: false);
        return parsed is ClassDeclarationSyntax { CloseBraceToken: { IsMissing: false } close }
            ? new CodeBlock(text.IndexOf('@', match.Index), open, open + close.SpanStart - header.Length)
            : null;
    }

    public async Task<MultiFileResult> RunAsync(string path, int offset, CancellationToken cancellationToken)
    {
        var text = await workspace.GetTextAsync(path);
        if (Target(path, text, offset) is not { } target || BlockAt(text, offset) is not { } block)
            return Failed("No @code block here that can move");
        if (workspace.TryGetAdditionalDocument(path) is not { } razor)
            return Failed($"{Path.GetFileName(path)} is not part of a project");

        var current = razor.Project.Solution.WithAdditionalDocumentText(razor.Id, SourceText.From(text, Encoding.UTF8)).GetProject(razor.Project.Id)!;
        var document = await RazorSource.GeneratedAsync(current, path, cancellationToken);
        if (document == null || await document.GetSyntaxRootAsync(cancellationToken) is not { } generated)
            return Failed("The project does not compile its Razor files here; is it restored?");

        var fileScoped = current.ParseOptions is CSharpParseOptions { LanguageVersion: >= LanguageVersion.CSharp10 };
        var code = CodeBehind(text, block, generated, fileScoped);
        if (code == null)
            return Failed("The @code block has markup or a syntax error in it, so it cannot be a C# file");

        var edit = Removal(text, block);
        var remaining = text.Remove(edit.Start, edit.Length).Insert(edit.Start, edit.NewText);
        var after = current.Solution
            .WithAdditionalDocumentText(razor.Id, SourceText.From(remaining, Encoding.UTF8))
            .GetProject(current.Id)!
            .AddDocument(Path.GetFileName(target), SourceText.From(code), filePath: target);
        code = await WithoutUnusedUsingsAsync(after, cancellationToken);

        await workspace.CreateAsync(target, code);
        return new MultiFileResult(true, $"Moved @code to {Path.GetFileName(target)}", [edit], [], [target], workspace.Describe());
    }

    // The new file, with every using the .razor file has; null when the block is not just C#.
    public static string? CodeBehind(string text, CodeBlock block, SyntaxNode generated, bool fileScoped)
    {
        var component = generated.DescendantNodes().OfType<ClassDeclarationSyntax>().FirstOrDefault(c => c.Modifiers.Any(SyntaxKind.PartialKeyword));
        if (component == null)
            return null;

        var newLine = text.Contains("\r\n") ? "\r\n" : "\n";
        var name = component.Identifier.Text;
        if (component.TypeParameterList is { } parameters)
            name += $"<{string.Join(", ", parameters.Parameters.Select(p => p.Identifier.Text))}>";

        var body = text[(block.Open + 1)..block.Close].TrimEnd();
        body = LeadingBlankLines().IsMatch(body) ? LeadingBlankLines().Replace(body, "") : "    " + body.TrimStart();
        var declaration = $"public partial class {name}{newLine}{{{newLine}{body}{newLine}}}{newLine}";

        var usings = generated.DescendantNodes()
            .OfType<UsingDirectiveSyntax>()
            .Select(UsingText)
            .Distinct()
            .ToList();

        var code = new StringBuilder();
        foreach (var directive in usings)
            code.Append(directive).Append(newLine);
        if (usings.Count > 0)
            code.Append(newLine);

        var ns = component.Ancestors().OfType<BaseNamespaceDeclarationSyntax>().FirstOrDefault()?.Name.ToString();
        if (ns == null)
            code.Append(declaration);
        else if (fileScoped)
            code.Append($"namespace {ns};{newLine}{newLine}{declaration}");
        else
            code.Append($"namespace {ns}{newLine}{{{newLine}{declaration}}}{newLine}");

        var result = code.ToString();
        var parsed = CSharpSyntaxTree.ParseText(result, new CSharpParseOptions(LanguageVersion.Preview));
        return parsed.GetDiagnostics().Any(d => d.Severity == DiagnosticSeverity.Error) ? null : result;
    }

    // From its parts, as the generator puts #line and #nullable in the middle of a using.
    static string UsingText(UsingDirectiveSyntax directive)
    {
        var modifier = directive.StaticKeyword.IsKind(SyntaxKind.StaticKeyword) ? "static " : "";
        var alias = directive.Alias == null ? "" : $"{directive.Alias.Name} = ";
        return $"using {modifier}{alias}{directive.NamespaceOrType.ToString().Replace("global::", "")};";
    }

    // Takes the block out, with one blank line left between what is above and below it.
    public static TextEdit Removal(string text, CodeBlock block)
    {
        var newLine = text.Contains("\r\n") ? "\r\n" : "\n";
        var start = text[..block.Start].TrimEnd().Length;
        var end = block.Close + 1;
        var rest = text[end..];
        var hasBelow = rest.Trim().Length > 0;
        end = hasBelow ? end + LeadingBlankLines().Match(rest).Length : text.Length;

        var between = start == 0 ? "" : hasBelow ? newLine + newLine : newLine;
        return new TextEdit(start, end - start, between);
    }

    // With errors in the file the compiler can miss what a using is for, so then they all stay.
    static async Task<string> WithoutUnusedUsingsAsync(Document document, CancellationToken cancellationToken)
    {
        var model = (await document.GetSemanticModelAsync(cancellationToken))!;
        var hasErrors = model.GetDiagnostics(cancellationToken: cancellationToken).Any(d => d.Severity == DiagnosticSeverity.Error);
        var cleaned = hasErrors ? document : await MoveToFile.RemoveUnusedUsingsAsync(document, cancellationToken);
        return (await cleaned.GetTextAsync(cancellationToken)).ToString().TrimStart('\r', '\n');
    }

    static MultiFileResult Failed(string message) => new(false, message, [], [], [], null);

    [GeneratedRegex(@"^[ \t]*@(?:code|functions)\s*\{", RegexOptions.Multiline)]
    private static partial Regex CodeDirective();

    [GeneratedRegex(@"^(?:[ \t]*\r?\n)+")]
    private static partial Regex LeadingBlankLines();
}
