using System.Text;
using Ide.Server.Rpc;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Text;

namespace Ide.Server.Triggers;

// `///` on the line above a member becomes its documentation comment: summary, a param per parameter,
// typeparam per type parameter, and returns when it returns something. The cursor lands in the summary.
public sealed class DocumentationComment : ITypingTrigger
{
    static readonly TriggerResult None = new([], -1);

    public string Id => "doc-comment";

    public async Task<TriggerResult> ExpandAsync(Document document, int offset, CancellationToken cancellationToken)
    {
        var root = await document.GetSyntaxRootAsync(cancellationToken);
        var text = await document.GetTextAsync(cancellationToken);
        if (root == null)
            return None;

        var line = text.Lines.GetLineFromPosition(offset);
        var lineText = line.ToString();
        var slashes = lineText.IndexOf("///", StringComparison.Ordinal);
        if (slashes < 0 || lineText[(slashes + 3)..].Trim().Length > 0 || lineText[..slashes].Trim().Length > 0)
            return None;

        // Only when the member right below has no documentation yet.
        var next = text.Lines.Count > line.LineNumber + 1 ? text.Lines[line.LineNumber + 1].ToString().TrimStart() : "";
        if (next.StartsWith("///"))
            return None;

        var token = root.FindToken(line.EndIncludingLineBreak);
        var member = token.Parent?.AncestorsAndSelf().OfType<MemberDeclarationSyntax>().FirstOrDefault(m => m.SpanStart >= line.End);
        if (member == null || member.GetFirstToken() != token)
            return None;

        var indentation = lineText[..slashes];
        var newLine = text.ToString().Contains("\r\n") ? "\r\n" : "\n";
        var lines = new List<string> { "/// <summary>", "/// ", "/// </summary>" };

        foreach (var parameter in TypeParameters(member))
            lines.Add($"/// <typeparam name=\"{parameter}\"></typeparam>");
        foreach (var parameter in Parameters(member))
            lines.Add($"/// <param name=\"{parameter}\"></param>");
        if (Returns(member))
            lines.Add("/// <returns></returns>");

        var block = new StringBuilder();
        for (var i = 0; i < lines.Count; i++)
            block.Append(i == 0 ? lines[i] : newLine + indentation + lines[i]);

        // The cursor goes after "/// " on the summary line.
        var start = line.Start + slashes;
        var cursor = start + lines[0].Length + newLine.Length + indentation.Length + lines[1].Length;
        return new TriggerResult([new TextEdit(start, offset - start, block.ToString())], cursor);
    }

    static IEnumerable<string> Parameters(MemberDeclarationSyntax member) => member switch
    {
        BaseMethodDeclarationSyntax method => method.ParameterList.Parameters.Select(p => p.Identifier.Text),
        DelegateDeclarationSyntax @delegate => @delegate.ParameterList.Parameters.Select(p => p.Identifier.Text),
        IndexerDeclarationSyntax indexer => indexer.ParameterList.Parameters.Select(p => p.Identifier.Text),
        TypeDeclarationSyntax { ParameterList: { } primary } => primary.Parameters.Select(p => p.Identifier.Text),
        _ => [],
    };

    static IEnumerable<string> TypeParameters(MemberDeclarationSyntax member) => member switch
    {
        MethodDeclarationSyntax { TypeParameterList: { } list } => list.Parameters.Select(p => p.Identifier.Text),
        TypeDeclarationSyntax { TypeParameterList: { } list } => list.Parameters.Select(p => p.Identifier.Text),
        DelegateDeclarationSyntax { TypeParameterList: { } list } => list.Parameters.Select(p => p.Identifier.Text),
        _ => [],
    };

    static bool Returns(MemberDeclarationSyntax member) => member switch
    {
        MethodDeclarationSyntax method => !IsVoid(method.ReturnType)
            && !(method.Modifiers.Any(SyntaxKind.AsyncKeyword) && method.ReturnType is IdentifierNameSyntax { Identifier.Text: "Task" or "ValueTask" }),
        DelegateDeclarationSyntax @delegate => !IsVoid(@delegate.ReturnType),
        _ => false,
    };

    static bool IsVoid(TypeSyntax type) => type is PredefinedTypeSyntax predefined && predefined.Keyword.IsKind(SyntaxKind.VoidKeyword);
}
