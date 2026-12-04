using Ide.Server.Rpc;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.Formatting;

namespace Ide.Server.Roslyn;

public static class Formatting
{
    // Formats with the file's own line endings, otherwise the edits mix \r\n into a \n file or the other way around.
    public static async Task<Document> FormatAnnotatedAsync(Document document, CancellationToken cancellationToken)
    {
        var options = document.Project.Solution.Options.WithChangedOption(
            FormattingOptions.NewLine, LanguageNames.CSharp, await NewLineAsync(document, cancellationToken));
        return await Formatter.FormatAsync(document, Formatter.Annotation, options, cancellationToken);
    }

    public static async Task<string> NewLineAsync(Document document, CancellationToken cancellationToken)
    {
        var text = await document.GetTextAsync(cancellationToken);
        return text.ToString().Contains("\r\n") ? "\r\n" : "\n";
    }

    public static async Task<IReadOnlyList<TextEdit>> EditsAsync(Document updated, Document original, CancellationToken cancellationToken)
    {
        var changes = await updated.GetTextChangesAsync(original, cancellationToken);
        return changes.Select(c => new TextEdit(c.Span.Start, c.Span.Length, c.NewText ?? "")).ToList();
    }

    // A member's first line has no indentation in ToString(), the rest has the type's; this takes that off.
    public static string Dedent(string text)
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
