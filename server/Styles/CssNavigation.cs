using System.Text.RegularExpressions;
using Ide.Server.Rpc;
using Ide.Server.Workspace;

namespace Ide.Server.Styles;

// From a class in markup to its rules, from a class in a stylesheet to where it is used, and all of those together.
public static partial class CssNavigation
{
    const int MaxTargets = 50;
    const int MaxUsages = 1000;
    const long MaxFileSize = 1_000_000;

    public static async Task<IReadOnlyList<DefinitionTarget>> TargetsAsync(WorkspaceState workspace, string path, int offset, CancellationToken cancellationToken)
    {
        if (await ClassAtAsync(workspace, path, offset) is not { } name)
            return [];
        if (IsCss(path))
            return (await MarkupAsync(workspace, path, name, cancellationToken)).Take(MaxTargets).Select(u => Target(u.LineText.Trim(), u)).ToList();

        // A framework names a class in dozens of selectors; the rules for the class itself are the ones to go to.
        var rules = await RulesAsync(workspace, path, name);
        var exact = rules.Where(r => r.IsExact).ToList();
        return (exact.Count > 0 ? exact : rules).Take(MaxTargets).Select(r => Target(r.Selector, r.Usage)).ToList();
    }

    // null when there is no class at the offset.
    public static async Task<UsagesResult?> UsagesAsync(WorkspaceState workspace, string path, int offset, CancellationToken cancellationToken)
    {
        if (await ClassAtAsync(workspace, path, offset) is not { } name)
            return null;

        var rules = (await RulesAsync(workspace, path, name)).Select(r => r.Usage);
        var markup = await MarkupAsync(workspace, path, name, cancellationToken);
        return new UsagesResult("." + name, rules.Concat(markup).Take(MaxUsages).ToList(), null);
    }

    static bool IsCss(string path) => path.EndsWith(".css", StringComparison.OrdinalIgnoreCase);

    static async Task<string?> ClassAtAsync(WorkspaceState workspace, string path, int offset) =>
        IsCss(path) || Stylesheets.IsMarkup(path) ? ClassAt(path, await workspace.GetTextAsync(path), offset) : null;

    public static string? ClassAt(string path, string text, int offset)
    {
        var start = Math.Clamp(offset, 0, text.Length);
        var end = start;
        while (start > 0 && IsNameCharacter(text[start - 1]))
            start--;
        while (end < text.Length && IsNameCharacter(text[end]))
            end++;
        // On the dot of a selector counts as on the class.
        if (start == end && end < text.Length && text[end] == '.')
            return ClassAt(path, text, end + 1);
        if (start == end || char.IsDigit(text[start]))
            return null;

        var name = text[start..end];
        var css = IsCss(path) ? text : OnlyStyleBlocks(text);
        if (Rules(css, name).Any(r => r.Offset == start))
            return name;
        return !IsCss(path) && InClassAttribute(text, start) ? name : null;
    }

    static bool IsNameCharacter(char c) => char.IsLetterOrDigit(c) || c is '-' or '_';

    // Also in a string of an expression in it, like class="tab @(open ? "active" : "")", and in an attribute like ActiveClass.
    static bool InClassAttribute(string text, int start)
    {
        if (start > 0 && text[start - 1] is '@' or '.')
            return false;
        var tag = TagStart().Matches(text[Math.Max(0, start - 2000)..start]).LastOrDefault();
        if (tag == null)
            return false;

        var inTag = text[(Math.Max(0, start - 2000) + tag.Index)..start];
        var attribute = ClassAttribute().Matches(inTag).LastOrDefault();
        return attribute != null && !AttributeEnd().IsMatch(inTag[(attribute.Index + attribute.Length)..]);
    }

    static async Task<List<(string Selector, bool IsExact, Usage Usage)>> RulesAsync(WorkspaceState workspace, string path, string name)
    {
        var sheets = (await Stylesheets.ForAsync(workspace, path)).ToList();
        if (!sheets.Any(s => s.Path.Equals(path, StringComparison.OrdinalIgnoreCase)))
            sheets.Insert(0, new Stylesheet(path, await workspace.GetTextAsync(path)));

        return sheets
            .SelectMany(sheet => Rules(IsCss(sheet.Path) ? sheet.Text : OnlyStyleBlocks(sheet.Text), name)
                .Select(r => (r.Selector, r.IsExact, UsageAt(sheet.Path, sheet.Text, r.Offset, name.Length, true))))
            .ToList();
    }

    // Every rule with the class in its selector, once, with where the class is in it.
    public static IEnumerable<(string Selector, bool IsExact, int Offset)> Rules(string css, string name)
    {
        // As long as it was, so the offsets stay.
        var text = Comment().Replace(css, m => new string(' ', m.Length));
        var last = -1;
        foreach (Match match in Regex.Matches(text, $@"\.{Regex.Escape(name)}(?![\w-])"))
        {
            var open = text.IndexOfAny(['{', '}', ';'], match.Index);
            if (open < 0 || text[open] != '{' || open == last)
                continue;
            last = open;

            var start = match.Index == 0 ? 0 : text.LastIndexOfAny(['{', '}', ';'], match.Index - 1) + 1;
            var selector = Whitespace().Replace(text[start..open].Trim(), " ");
            yield return (selector, selector.Split(',').Any(s => s.Trim() == "." + name), match.Index + 1);
        }
    }

    static async Task<List<Usage>> MarkupAsync(WorkspaceState workspace, string path, string name, CancellationToken cancellationToken)
    {
        var found = new List<Usage>();
        if (workspace.Solution == null)
            return found;

        var word = new Regex($@"(?<![\w-]){Regex.Escape(name)}(?![\w-])");
        foreach (var file in Stylesheets.RelatedFiles(ProjectFiles.Describe(workspace.Solution), path).Where(Stylesheets.IsMarkup))
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (!File.Exists(file) || new FileInfo(file).Length > MaxFileSize)
                continue;
            var text = await workspace.GetTextAsync(file);
            found.AddRange(word.Matches(text).Where(m => InClassAttribute(text, m.Index)).Select(m => UsageAt(file, text, m.Index, name.Length, false)));
        }
        return found;
    }

    static string OnlyStyleBlocks(string markup)
    {
        var result = new string(' ', markup.Length).ToCharArray();
        foreach (var content in StyleBlock().Matches(markup).Select(m => m.Groups["css"]))
            content.Value.CopyTo(0, result, content.Index, content.Length);
        return new string(result);
    }

    const int MaxLineText = 300;

    static Usage UsageAt(string path, string text, int offset, int length, bool isDefinition)
    {
        var start = offset == 0 ? 0 : text.LastIndexOf('\n', offset - 1) + 1;
        var end = text.IndexOf('\n', offset) is >= 0 and var newLine ? newLine : text.Length;
        var line = text.AsSpan(0, start).Count('\n') + 1;

        // A minified stylesheet is one line.
        var column = offset - start;
        var lineText = text[start..end].TrimEnd('\r');
        if (lineText.Length > MaxLineText)
        {
            var from = Math.Max(0, column - 20);
            lineText = lineText.Substring(from, Math.Min(MaxLineText, lineText.Length - from));
            column -= from;
        }
        return new Usage(path, offset, line, column, length, lineText, isDefinition);
    }

    static DefinitionTarget Target(string label, Usage usage) =>
        new(label.Length > 80 ? label[..80] + "..." : label, $"{Path.GetFileName(usage.Path)}:{usage.Line}", usage.Path, usage.Offset, 0, 0, false);

    [GeneratedRegex(@"(?<!\w)<[A-Za-z][\w.-]*(?=\s)")]
    private static partial Regex TagStart();

    [GeneratedRegex(@"\s\w*class\s*=\s*[""']", RegexOptions.IgnoreCase)]
    private static partial Regex ClassAttribute();

    // The quote that ends the value, with the next attribute or the end of the tag behind it.
    [GeneratedRegex(@"[""'](?:\s+[\w@:.-]+\s*=|\s*/?>)")]
    private static partial Regex AttributeEnd();

    [GeneratedRegex(@"/\*[\s\S]*?\*/")]
    private static partial Regex Comment();

    [GeneratedRegex(@"\s+")]
    private static partial Regex Whitespace();

    [GeneratedRegex(@"<style\b[^>]*>(?<css>[\s\S]*?)</style>", RegexOptions.IgnoreCase)]
    private static partial Regex StyleBlock();
}
