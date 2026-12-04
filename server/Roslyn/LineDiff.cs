using Ide.Server.Rpc;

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
}
