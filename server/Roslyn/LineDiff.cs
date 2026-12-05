using Ide.Server.Rpc;
using Microsoft.CodeAnalysis.Text;

namespace Ide.Server.Roslyn;

// The lines that differ between two versions of a file, with some context, for a preview.
public static class LineDiff
{
    public static IReadOnlyList<DiffLine> Of(string before, string after, int context = 1)
    {
        var a = before.Replace("\r\n", "\n").Split('\n');
        var b = after.Replace("\r\n", "\n").Split('\n');

        // Longest common subsequence of lines; files are small enough for the plain table.
        var lengths = new int[a.Length + 1, b.Length + 1];
        for (var i = a.Length - 1; i >= 0; i--)
            for (var j = b.Length - 1; j >= 0; j--)
                lengths[i, j] = a[i] == b[j] ? lengths[i + 1, j + 1] + 1 : Math.Max(lengths[i + 1, j], lengths[i, j + 1]);

        var all = new List<DiffLine>();
        int x = 0, y = 0;
        while (x < a.Length || y < b.Length)
        {
            if (x < a.Length && y < b.Length && a[x] == b[y]) { all.Add(new DiffLine(" ", a[x])); x++; y++; }
            // Removed lines before the lines that replace them.
            else if (x < a.Length && (y == b.Length || lengths[x + 1, y] >= lengths[x, y + 1])) { all.Add(new DiffLine("-", a[x])); x++; }
            else { all.Add(new DiffLine("+", b[y])); y++; }
        }

        // Only changed lines and their context; a run of unchanged lines in between becomes one "~".
        var keep = new bool[all.Count];
        for (var i = 0; i < all.Count; i++)
        {
            if (all[i].Kind == " ")
                continue;
            for (var k = Math.Max(0, i - context); k <= Math.Min(all.Count - 1, i + context); k++)
                keep[k] = true;
        }

        var result = new List<DiffLine>();
        for (var i = 0; i < all.Count; i++)
        {
            if (keep[i])
                result.Add(all[i]);
            else if (result.Count > 0 && result[^1].Kind != "~" && i < all.Count - 1 && keep.Skip(i).Any(k => k))
                result.Add(new DiffLine("~", ""));
        }
        return result;
    }

    // The same comparison as text changes: one per run of changed lines, so changes in different places of a
    // file stay apart (Roslyn's own diff of two unrelated texts is one change over everything).
    public static IReadOnlyList<TextChange> Changes(SourceText before, SourceText after)
    {
        var a = LinesOf(before);
        var b = LinesOf(after);

        // Only the part between the common start and end needs the table.
        var start = 0;
        while (start < a.Count && start < b.Count && a[start].Text == b[start].Text)
            start++;
        var endA = a.Count;
        var endB = b.Count;
        while (endA > start && endB > start && a[endA - 1].Text == b[endB - 1].Text)
        {
            endA--;
            endB--;
        }

        var n = endA - start;
        var m = endB - start;
        var lengths = new int[n + 1, m + 1];
        for (var i = n - 1; i >= 0; i--)
            for (var j = m - 1; j >= 0; j--)
                lengths[i, j] = a[start + i].Text == b[start + j].Text ? lengths[i + 1, j + 1] + 1 : Math.Max(lengths[i + 1, j], lengths[i, j + 1]);

        var changes = new List<TextChange>();
        int x = 0, y = 0;
        while (x < n || y < m)
        {
            if (x < n && y < m && a[start + x].Text == b[start + y].Text)
            {
                x++;
                y++;
                continue;
            }

            var from = x < n ? a[start + x].Start : (start + x < a.Count ? a[start + x].Start : before.Length);
            var removedTo = from;
            var added = new System.Text.StringBuilder();
            while (x < n || y < m)
            {
                if (x < n && y < m && a[start + x].Text == b[start + y].Text)
                    break;
                if (x < n && (y == m || lengths[x + 1, y] >= lengths[x, y + 1]))
                {
                    removedTo = a[start + x].Start + a[start + x].Text.Length;
                    x++;
                }
                else
                {
                    added.Append(b[start + y].Text);
                    y++;
                }
            }
            changes.Add(new TextChange(TextSpan.FromBounds(from, removedTo), added.ToString()));
        }
        return changes;
    }

    // Each line with its line break, where it starts.
    static List<(int Start, string Text)> LinesOf(SourceText text) =>
        text.Lines.Select(l => (l.Start, text.ToString(l.SpanIncludingLineBreak))).Where(l => l.Item2.Length > 0).ToList();
}
