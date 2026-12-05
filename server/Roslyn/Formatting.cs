using Ide.Server.Rpc;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.Formatting;

namespace Ide.Server.Roslyn;

public static class Formatting
{
    // Formats what is annotated in the file's own style: its line endings, and tabs or spaces as it indents now.
    // Roslyn's defaults (spaces, \r\n) would otherwise mix into a file that does it differently.
    public static async Task<Document> FormatAnnotatedAsync(Document document, CancellationToken cancellationToken) =>
        await Formatter.FormatAsync(document, Formatter.Annotation, await OptionsAsync(document, document, cancellationToken), cancellationToken);

    // A whole file, in the style of another one: for new files that go next to it.
    public static async Task<Document> FormatLikeAsync(Document document, Document like, CancellationToken cancellationToken) =>
        await Formatter.FormatAsync(document, await OptionsAsync(document, like, cancellationToken), cancellationToken);

    // Only what changed compared to the original, in the file's own style.
    public static async Task<Document> FormatChangesAsync(Document changed, Document original, CancellationToken cancellationToken)
    {
        var changes = await changed.GetTextChangesAsync(original, cancellationToken);
        var spans = new List<Microsoft.CodeAnalysis.Text.TextSpan>();
        var delta = 0;
        foreach (var change in changes.OrderBy(c => c.Span.Start))
        {
            var length = change.NewText?.Length ?? 0;
            spans.Add(new Microsoft.CodeAnalysis.Text.TextSpan(change.Span.Start + delta, length));
            delta += length - change.Span.Length;
        }
        return spans.Count == 0
            ? changed
            : await Formatter.FormatAsync(changed, spans, await OptionsAsync(changed, original, cancellationToken), cancellationToken);
    }

    static async Task<Microsoft.CodeAnalysis.Options.OptionSet> OptionsAsync(Document document, Document like, CancellationToken cancellationToken)
    {
        var text = (await like.GetTextAsync(cancellationToken)).ToString();
        var indented = text.Split('\n').Where(l => l.Length > 0 && (l[0] == '\t' || l[0] == ' ')).ToList();
        var tabs = indented.Count(l => l[0] == '\t') > indented.Count / 2;
        var size = tabs ? 4 : SpaceIndentation(indented);

        return document.Project.Solution.Options
            .WithChangedOption(FormattingOptions.NewLine, LanguageNames.CSharp, text.Contains("\r\n") ? "\r\n" : "\n")
            .WithChangedOption(FormattingOptions.UseTabs, LanguageNames.CSharp, tabs)
            .WithChangedOption(FormattingOptions.TabSize, LanguageNames.CSharp, size)
            .WithChangedOption(FormattingOptions.IndentationSize, LanguageNames.CSharp, size);
    }

    // The smallest step the lines are indented by, 2 or 4.
    static int SpaceIndentation(IEnumerable<string> lines)
    {
        var depths = lines.Select(l => l.Length - l.TrimStart(' ').Length).Where(d => d > 0).ToList();
        return depths.Count > 0 && depths.All(d => d % 4 == 0) ? 4 : depths.Count > 0 && depths.Min() == 2 ? 2 : 4;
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
