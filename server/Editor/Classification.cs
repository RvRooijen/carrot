using Ide.Server.Rpc;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.Classification;
using Microsoft.CodeAnalysis.Text;

namespace Ide.Server.Editor;

// What Roslyn knows a name is, so the editor can color types, parameters and locals apart. The editor's own
// highlighting only sees words, not what they refer to.
public static class Classification
{
    // The order the app's legend uses.
    public static readonly string[] Kinds = ["type", "interface", "parameter", "local", "method", "member", "keyword", "string", "number", "comment"];

    static readonly Dictionary<string, int> KindOf = new()
    {
        [ClassificationTypeNames.ClassName] = 0,
        [ClassificationTypeNames.RecordClassName] = 0,
        [ClassificationTypeNames.StructName] = 0,
        [ClassificationTypeNames.RecordStructName] = 0,
        [ClassificationTypeNames.DelegateName] = 0,
        [ClassificationTypeNames.EnumName] = 1,
        [ClassificationTypeNames.InterfaceName] = 1,
        [ClassificationTypeNames.TypeParameterName] = 1,
        [ClassificationTypeNames.ParameterName] = 2,
        [ClassificationTypeNames.LocalName] = 3,
        [ClassificationTypeNames.MethodName] = 4,
        [ClassificationTypeNames.ExtensionMethodName] = 4,
        [ClassificationTypeNames.FieldName] = 5,
        [ClassificationTypeNames.PropertyName] = 5,
        [ClassificationTypeNames.EventName] = 5,
        [ClassificationTypeNames.ConstantName] = 5,
        [ClassificationTypeNames.EnumMemberName] = 5,
    };

    // What the editor colors itself in C#, but not in the C# of a Razor file.
    static readonly Dictionary<string, int> SyntaxKindOf = new()
    {
        [ClassificationTypeNames.Keyword] = 6,
        [ClassificationTypeNames.ControlKeyword] = 6,
        [ClassificationTypeNames.PreprocessorKeyword] = 6,
        [ClassificationTypeNames.StringLiteral] = 7,
        [ClassificationTypeNames.VerbatimStringLiteral] = 7,
        [ClassificationTypeNames.StringEscapeCharacter] = 7,
        [ClassificationTypeNames.NumericLiteral] = 8,
        [ClassificationTypeNames.Comment] = 9,
        [ClassificationTypeNames.XmlDocCommentText] = 9,
        [ClassificationTypeNames.XmlDocCommentDelimiter] = 9,
        [ClassificationTypeNames.XmlDocCommentName] = 9,
        [ClassificationTypeNames.XmlDocCommentAttributeName] = 9,
        [ClassificationTypeNames.XmlDocCommentAttributeQuotes] = 9,
        [ClassificationTypeNames.XmlDocCommentAttributeValue] = 9,
    };

    // The C# in a Razor file, by the code that is generated from it.
    public static async Task<ClassificationResult> ForRazorAsync(RazorSource.Mapping razor, CancellationToken cancellationToken)
    {
        var text = await razor.Generated.GetTextAsync(cancellationToken);
        var spans = await Classifier.GetClassifiedSpansAsync(razor.Generated, new TextSpan(0, text.Length), cancellationToken);

        var found = new List<(TextSpan Span, int Kind)>();
        foreach (var span in spans)
        {
            if (!KindOf.TryGetValue(span.ClassificationType, out var kind) && !SyntaxKindOf.TryGetValue(span.ClassificationType, out kind))
                continue;
            if (razor.ToRazor(span.TextSpan) is { Length: > 0 } mapped)
                found.Add((mapped, kind));
        }
        // What a name is goes over that it is a word, like for the `var` of a type.
        var ordered = found.GroupBy(f => f.Span).Select(g => (Span: g.Key, Kind: g.Min(f => f.Kind))).OrderBy(f => f.Span.Start).ToList();
        return new ClassificationResult(ordered.Select(f => f.Span.Start).ToList(), ordered.Select(f => f.Span.Length).ToList(), ordered.Select(f => f.Kind).ToList());
    }

    public static async Task<ClassificationResult> ForDocumentAsync(Document document, CancellationToken cancellationToken)
    {
        var text = await document.GetTextAsync(cancellationToken);
        var spans = await Classifier.GetClassifiedSpansAsync(document, new TextSpan(0, text.Length), cancellationToken);

        var starts = new List<int>();
        var lengths = new List<int>();
        var kinds = new List<int>();
        foreach (var span in spans.OrderBy(s => s.TextSpan.Start))
        {
            if (!KindOf.TryGetValue(span.ClassificationType, out var kind))
                continue;
            starts.Add(span.TextSpan.Start);
            lengths.Add(span.TextSpan.Length);
            kinds.Add(kind);
        }
        return new ClassificationResult(starts, lengths, kinds);
    }
}
