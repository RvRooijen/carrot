using Ide.Server.Rpc;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.Classification;
using Microsoft.CodeAnalysis.Text;

namespace Ide.Server.Editor;

// What Roslyn knows a name is, so the editor can color types, parameters and locals apart. The editor's own
// highlighting only sees words, not what they refer to.
public static class Classification
{
    // The order the app's legend uses.
    public static readonly string[] Kinds = ["type", "interface", "parameter", "local", "method", "member"];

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
