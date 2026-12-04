using Ide.Server.Implementation;
using Ide.Server.Roslyn;
using Ide.Server.Rpc;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Formatting;

namespace Ide.Server.Generate;

// Adds a method with the signature from the dialog to the type at the cursor. The body comes from the preview
// the person accepted, or from Claude when there was none.
public sealed class MethodGenerator(MethodImplementer implementer)
{
    public async Task<ActionResult> RunAsync(Document document, TypeDeclarationSyntax type, GenerateMethodRequest request, CancellationToken cancellationToken)
    {
        var signatureError = await ValidateAsync(document, request, cancellationToken);
        if (signatureError != null)
            return new ActionResult(false, signatureError, []);

        var (withStub, stub, symbol, _) = await AddStubAsync(document, type, request, cancellationToken);

        var body = request.Body != null
            ? MethodImplementer.ParseBody(request.Body)
            : await implementer.RequestBodyAsync(withStub, symbol, cancellationToken);

        if (body == null)
            return new ActionResult(true, $"Added {request.Name}, but there was no body", await Formatting.EditsAsync(withStub, document, cancellationToken));

        var implemented = await MethodImplementer.ApplyBodyAsync(withStub, stub, body, cancellationToken);
        return new ActionResult(true, $"Generated {request.Name}", await Formatting.EditsAsync(implemented, document, cancellationToken));
    }

    public async Task<MethodPreview> PreviewAsync(Document document, TypeDeclarationSyntax type, GenerateMethodRequest request, CancellationToken cancellationToken)
    {
        var signatureError = await ValidateAsync(document, request, cancellationToken);
        if (signatureError != null)
            return new MethodPreview(false, signatureError, null, null);

        var (withStub, stub, symbol, marker) = await AddStubAsync(document, type, request, cancellationToken);
        var body = await implementer.RequestBodyAsync(withStub, symbol, cancellationToken);
        if (body == null)
            return new MethodPreview(false, "Claude did not return a method body", null, null);

        // Format it in place so the preview looks exactly like what Next will insert.
        var implemented = await MethodImplementer.ApplyBodyAsync(withStub, stub, body, cancellationToken);
        var root = await implemented.GetSyntaxRootAsync(cancellationToken);
        var method = root!.GetAnnotatedNodes(marker).OfType<MethodDeclarationSyntax>().Single();

        return new MethodPreview(true, null, Dedent(method.ToString()), body.ToString());
    }

    static async Task<(Document Document, MethodDeclarationSyntax Stub, IMethodSymbol Symbol, SyntaxAnnotation Marker)> AddStubAsync(
        Document document, TypeDeclarationSyntax type, GenerateMethodRequest request, CancellationToken cancellationToken)
    {
        var newLine = await Formatting.NewLineAsync(document, cancellationToken);
        var eol = SyntaxFactory.EndOfLine(newLine);
        var marker = new SyntaxAnnotation();

        var method = ((MethodDeclarationSyntax)SyntaxFactory.ParseMemberDeclaration(Signature(request) + " { }")!)
            .WithAdditionalAnnotations(Formatter.Annotation, marker);

        // After the member the cursor is in (or the last one before it), like Rider does.
        var anchor = type.Members.LastOrDefault(m => m.SpanStart <= request.Offset);
        var newType = anchor != null
            ? type.InsertNodesAfter(anchor, [method.WithLeadingTrivia(eol).WithTrailingTrivia(eol)])
            : type.Members.Count > 0
                ? type.InsertNodesBefore(type.Members[0], [method.WithTrailingTrivia(eol, eol)])
                : type.AddMembers(method.WithTrailingTrivia(eol));

        var root = await document.GetSyntaxRootAsync(cancellationToken);
        var withStub = await Formatting.FormatAnnotatedAsync(document.WithSyntaxRoot(root!.ReplaceNode(type, newType)), cancellationToken);

        var stubRoot = await withStub.GetSyntaxRootAsync(cancellationToken);
        var stub = stubRoot!.GetAnnotatedNodes(marker).OfType<MethodDeclarationSyntax>().Single();
        var model = await withStub.GetSemanticModelAsync(cancellationToken);
        var symbol = model!.GetDeclaredSymbol(stub, cancellationToken)!;

        return (withStub, stub, symbol, marker);
    }

    public static string Signature(GenerateMethodRequest request)
    {
        var modifiers = new List<string> { request.Visibility };
        if (request.IsStatic) modifiers.Add("static");
        if (request.IsAsync) modifiers.Add("async");

        var parameters = string.Join(", ", request.Parameters.Select(p => $"{p.Type} {p.Name}"));
        return $"{string.Join(' ', modifiers)} {request.ReturnType} {request.Name}({parameters})";
    }

    static async Task<string?> ValidateAsync(Document document, GenerateMethodRequest request, CancellationToken cancellationToken)
    {
        if (!SyntaxFacts.IsValidIdentifier(request.Name))
            return $"'{request.Name}' is not a valid method name";

        foreach (var parameter in request.Parameters)
        {
            if (!SyntaxFacts.IsValidIdentifier(parameter.Name))
                return $"'{parameter.Name}' is not a valid parameter name";
        }

        if (request.Parameters.Select(p => p.Name).Distinct().Count() != request.Parameters.Count)
            return "Parameter names must be unique";

        var types = new[] { request.ReturnType }.Concat(request.Parameters.Select(p => p.Type)).ToList();
        var known = await TypeLookup.ValidateAsync(document, request.Offset, types, cancellationToken);
        var unknown = types.Where((_, i) => !known[i]).ToList();
        if (unknown.Count > 0)
            return $"Unknown type: {string.Join(", ", unknown)}";

        var parsed = SyntaxFactory.ParseMemberDeclaration(Signature(request) + " { }");
        if (parsed is not MethodDeclarationSyntax || parsed.ContainsDiagnostics)
            return "Signature does not parse";

        return null;
    }

    // The method's first line has no indentation in ToString(), the rest has the class's.
    static string Dedent(string text)
    {
        var lines = text.Replace("\r\n", "\n").Split('\n');
        var indent = lines.Skip(1)
            .Where(l => l.Trim().Length > 0)
            .Select(l => l.Length - l.TrimStart().Length)
            .DefaultIfEmpty(0)
            .Min();

        return string.Join("\n", lines.Select((l, i) => i == 0 || l.Length < indent ? l.TrimStart() : l[indent..]));
    }
}
