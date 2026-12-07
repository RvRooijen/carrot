using System.Text.RegularExpressions;
using Ide.Server.Rpc;

namespace Ide.Server.Completion;

// What accepting a completion item changes in the generated code, as edits to the Razor file.
public static partial class RazorEdits
{
    // For an override Roslyn writes the whole member again, from `protected` on and indented as in the generated code.
    // before is what it replaces up to the word, wordStart where that word is in the Razor file. Gives what goes in place
    // of the word, and the edit for the modifiers when those change.
    public static (string InsertText, TextEdit? Modifiers)? Override(string before, string member, int wordStart)
    {
        const string keyword = "override ";
        var line = before[(before.LastIndexOf('\n') + 1)..];
        var typed = line.TrimStart();
        var written = member.TrimStart();
        var end = written.IndexOf(keyword, StringComparison.Ordinal) + keyword.Length;
        if (!typed.EndsWith(keyword, StringComparison.Ordinal) || end < keyword.Length)
            return null;

        var indentation = member[..^written.Length];
        var deeper = indentation.Length - indentation.LastIndexOf('\n') - 1 - (line.Length - typed.Length);
        var lines = written[end..].Split('\n').Select((l, i) => i == 0 ? l : l[Math.Clamp(deeper, 0, l.Length - l.TrimStart(' ', '\t').Length)..]);

        var modifiers = written[..end];
        return (string.Join('\n', lines), modifiers == typed ? null : new TextEdit(wordStart - typed.Length, typed.Length, modifiers));
    }

    // A using becomes an @using. Other edits have no place in the Razor file.
    public static IReadOnlyList<TextEdit> Usings(IEnumerable<TextEdit> generatedEdits, string razor)
    {
        var names = generatedEdits
            .SelectMany(e => UsingDirective().Matches(e.NewText))
            .Select(m => m.Groups["name"].Value)
            .Distinct()
            .ToList();
        if (names.Count == 0)
            return [];

        // After the other usings, or else below @page and the like.
        var newLine = razor.Contains("\r\n") ? "\r\n" : "\n";
        var after = RazorUsing().Matches(razor).LastOrDefault() ?? TopDirectives().Match(razor);
        var offset = after.Success ? after.Index + after.Length : 0;
        var before = offset > 0 && razor[offset - 1] != '\n' ? newLine : "";
        return [new TextEdit(offset, 0, before + string.Concat(names.Select(n => $"@using {n}{newLine}")))];
    }

    [GeneratedRegex(@"\busing\s+(?:global::)?(?<name>[\w.]+)\s*;")]
    private static partial Regex UsingDirective();

    [GeneratedRegex(@"^@using[ \t]+[^\r\n(]+(?:\r?\n|\z)", RegexOptions.Multiline)]
    private static partial Regex RazorUsing();

    [GeneratedRegex(@"\A(?:@(?:page|layout|namespace|inherits|model|attribute|rendermode)\b[^\r\n]*(?:\r?\n|\z))+")]
    private static partial Regex TopDirectives();
}
