using System.Text.RegularExpressions;
using Ide.Server.Rpc;
using Ide.Server.Workspace;

namespace Ide.Server.Search;

// Text search through the files of the solution: what the explorer shows, as the editor has them now
// (unsaved edits included). Binary and very large files are skipped.
public static class FindInFiles
{
    const int MaxMatches = 2000;
    const long MaxFileSize = 2_000_000;

    public static async Task<FindInFilesResult> RunAsync(WorkspaceState workspace, FindInFilesRequest request, CancellationToken cancellationToken)
    {
        if (workspace.Solution == null || request.Query.Length == 0)
            return new FindInFilesResult([], false, null);

        Regex pattern;
        try
        {
            var text = request.Regex ? request.Query : Regex.Escape(request.Query);
            if (request.WholeWord)
                text = $@"\b(?:{text})\b";
            pattern = new Regex(text, (request.MatchCase ? RegexOptions.None : RegexOptions.IgnoreCase) | RegexOptions.Multiline, TimeSpan.FromSeconds(1));
        }
        catch (ArgumentException e)
        {
            return new FindInFilesResult([], false, $"Not a valid regex: {e.Message}");
        }

        var files = ProjectFiles.Describe(workspace.Solution).SelectMany(p => p.Files).Distinct(StringComparer.OrdinalIgnoreCase);
        var matches = new List<Usage>();
        foreach (var path in files)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (!File.Exists(path) || new FileInfo(path).Length > MaxFileSize)
                continue;

            var content = await workspace.GetTextAsync(path);
            if (content.AsSpan(0, Math.Min(content.Length, 8000)).Contains('\0'))
                continue;

            var lineStarts = LineStarts(content);
            foreach (Match match in pattern.Matches(content))
            {
                if (match.Length == 0)
                    continue;
                var line = LineOf(lineStarts, match.Index);
                var start = lineStarts[line];
                var end = line + 1 < lineStarts.Count ? lineStarts[line + 1] : content.Length;
                var lineText = content[start..end].TrimEnd('\r', '\n');
                matches.Add(new Usage(path, match.Index, line + 1, match.Index - start, Math.Min(match.Length, lineText.Length - (match.Index - start)), lineText, false));
                if (matches.Count >= MaxMatches)
                    return new FindInFilesResult(matches, true, null);
            }
        }
        return new FindInFilesResult(matches, false, null);
    }

    static List<int> LineStarts(string text)
    {
        var starts = new List<int> { 0 };
        for (var i = 0; i < text.Length; i++)
        {
            if (text[i] == '\n')
                starts.Add(i + 1);
        }
        return starts;
    }

    static int LineOf(List<int> starts, int offset)
    {
        var index = starts.BinarySearch(offset);
        return index >= 0 ? index : ~index - 1;
    }
}
