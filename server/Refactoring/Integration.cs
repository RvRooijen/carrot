using System.Text;
using System.Text.RegularExpressions;
using Ide.Server.Claude;
using Ide.Server.Roslyn;
using Ide.Server.Rpc;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.FindSymbols;
using Microsoft.CodeAnalysis.Text;

namespace Ide.Server.Refactoring;

// Propose integration: the person wrote a new type (an interface, a class, a small implementation) that nothing
// uses yet. Claude looks through the solution for where it belongs and changes that code to use it, including
// the structural changes that takes (a static class that has to get it injected, its callers, the registration).
// Roslyn applies the edits and compiles the result; new errors go back to Claude once. Shown as a proposal.
public sealed partial class Integration(ClaudeCli claude, WorkspaceState workspace, Proposals proposals, ClientNotifications notifications)
{
    const string SystemPrompt = """
        You integrate new C# code into a solution. The person wrote a new type, sometimes with a small implementation, and nothing uses it yet. Find where in the solution it belongs (the existing code that does what it promises, or that should use it) and change that code to use it.

        You can read the solution with Read, Grep and Glob. Look before you change anything: find the code it replaces and everything that depends on that code.

        Rules:
        - The new type is the contract: keep its name and members as the person wrote them. Code that moves into one of its implementations may go there.
        - Make the structural changes it needs and nothing more. For example: a static class that has to get the new type injected becomes a normal class with a constructor; whatever used the static class gets an instance injected in turn; the new types are registered where the solution registers its services. Follow how the solution already does these things.
        - Code that the new type replaces is removed.
        - Keep the style of each file you change.
        - Reply with a section per file and nothing else.
          A changed file:
          ### relative/path/File.cs
          ```csharp
          <<<<<<< SEARCH
          exact lines from the file, enough to be unique
          =======
          the lines that replace them
          >>>>>>> REPLACE
          ```
          One code block per file, with as many SEARCH/REPLACE pairs in it as needed, in the order they appear in the file. Keep each SEARCH small: the lines that change and a line around them, never whole methods that stay the same.
          A new file:
          ### relative/path/File.cs (new)
          ```csharp
          the complete file
          ```
        - Paths are relative to the solution folder. Only .cs files.
        """;

    // Unused: nothing refers to it except its own declaration and the base lists of types that implement it.
    public static async Task<bool> IsUnusedAsync(Solution solution, INamedTypeSymbol type, CancellationToken cancellationToken)
    {
        if (!type.Locations.Any(l => l.IsInSource))
            return false;

        var references = await SymbolFinder.FindReferencesAsync(type, solution, cancellationToken);
        foreach (var location in references.SelectMany(r => r.Locations))
        {
            var root = await location.Document.GetSyntaxRootAsync(cancellationToken);
            var node = root!.FindNode(location.Location.SourceSpan);
            if (node.FirstAncestorOrSelf<BaseListSyntax>() != null)
                continue;
            if (type.DeclaringSyntaxReferences.Any(r => r.SyntaxTree == node.SyntaxTree && r.Span.Contains(node.Span)))
                continue;
            return false;
        }
        return true;
    }

    // Runs in the background while the person goes on working, so it has a cancel of its own.
    CancellationTokenSource? running;

    public void Cancel() => running?.Cancel();

    public async Task<ChangeProposal> ProposeAsync(Document document, INamedTypeSymbol type)
    {
        running?.Cancel();
        using var cancel = new CancellationTokenSource();
        running = cancel;
        try
        {
            return await ProposeAsync(document, type, cancel.Token);
        }
        finally
        {
            if (running == cancel)
                running = null;
        }
    }

    async Task<ChangeProposal> ProposeAsync(Document document, INamedTypeSymbol type, CancellationToken cancellationToken)
    {
        var before = document.Project.Solution;
        if (type.TypeKind == TypeKind.Interface && type.GetMembers().Length == 0)
            return Proposals.Refused($"{type.Name} has no members yet: write the contract first, that is what Claude integrates");
        if (before.FilePath is not { } solutionPath)
            return Proposals.Refused("No solution open");
        var folder = Path.GetDirectoryName(solutionPath)!;

        try
        {
            return await RunAsync(document, type, before, folder, cancellationToken);
        }
        finally
        {
            notifications.Done("integration");
        }
    }

    async Task<ChangeProposal> RunAsync(Document document, INamedTypeSymbol type, Solution before, string folder, CancellationToken cancellationToken)
    {
        notifications.Progress("integration", $"Looking for where {type.Name} belongs");
        void Activity(string text) => notifications.Progress("integration", text);
        var reply = await claude.CallAsync(new ClaudeCall(SystemPrompt, await PromptAsync(before, folder, type, cancellationToken), folder)
        {
            Tools = ["Read", "Grep", "Glob"],
            TimeLimit = TimeSpan.FromMinutes(8),
            KeepSession = true,
            OnActivity = Activity,
        }, cancellationToken);

        Console.Error.WriteLine($"[integration] {type.Name}:\n{reply.Text}");
        var (after, problems) = await ApplyReplyAsync(before, folder, document, reply.Text, cancellationToken);
        var errors = await NewErrorsAsync(before, after, cancellationToken);

        // One round back to Claude with what did not fit or does not compile.
        if ((problems.Count > 0 || errors.Count > 0) && reply.SessionId != null)
        {
            notifications.Progress("integration", $"Fixing {problems.Count + errors.Count} problem(s)");
            var fix = $"""
                Your changes have problems:
                {string.Join("\n", problems.Concat(errors).Select(p => $"- {p}"))}

                Your changes are not on disk. Reply again, in the same format, with the complete set of changes against the files as they are on disk, fixed.
                """;
            reply = await claude.CallAsync(new ClaudeCall(SystemPrompt, fix, folder)
            {
                Tools = ["Read", "Grep", "Glob"],
                TimeLimit = TimeSpan.FromMinutes(8),
                Resume = reply.SessionId,
                OnActivity = Activity,
            }, cancellationToken);
            Console.Error.WriteLine($"[integration] {type.Name}, fixed:\n{reply.Text}");
            (after, problems) = await ApplyReplyAsync(before, folder, document, reply.Text, cancellationToken);
            errors = await NewErrorsAsync(before, after, cancellationToken);
        }

        // Nothing usable: what Claude said instead is the best explanation there is.
        if (after == before)
            return Proposals.Refused(problems.FirstOrDefault() ?? $"Claude changed nothing: {Shorten(reply.Text)}");

        // Only the code in the preview; errors that are left show up in Problems once it is applied.
        return await proposals.ProposeAsync(before, after, document.Id, $"Integrated {type.Name}", null, [], cancellationToken);
    }

    static string Shorten(string text)
    {
        var flat = string.Join(' ', text.Split(['\r', '\n'], StringSplitOptions.RemoveEmptyEntries)).Trim();
        return flat.Length <= 400 ? flat : flat[..400] + "...";
    }

    static async Task<string> PromptAsync(Solution solution, string folder, INamedTypeSymbol type, CancellationToken cancellationToken)
    {
        // The new code: the files of the type and of its implementations or the interfaces it implements in source.
        var related = new List<ISymbol> { type };
        if (type.TypeKind == TypeKind.Interface)
            related.AddRange(await SymbolFinder.FindImplementationsAsync(type, solution, cancellationToken: cancellationToken));
        related.AddRange(type.AllInterfaces.Where(i => i.Locations.Any(l => l.IsInSource)));

        var files = related
            .SelectMany(s => s.Locations)
            .Where(l => l.IsInSource)
            .Select(l => l.SourceTree!)
            .Distinct()
            .ToList();

        var prompt = new StringBuilder();
        prompt.AppendLine($"Integrate the new {type.TypeKind.ToString().ToLowerInvariant()} `{type.Name}` into the solution {Path.GetFileName(solution.FilePath)}.");
        prompt.AppendLine();
        prompt.AppendLine("Projects:");
        foreach (var project in solution.Projects.Where(p => p.FilePath != null))
            prompt.AppendLine($"- {project.Name}: {Path.GetRelativePath(folder, project.FilePath!)}");

        foreach (var tree in files)
        {
            prompt.AppendLine();
            prompt.AppendLine($"{Path.GetRelativePath(folder, tree.FilePath)}, with the new code:");
            prompt.AppendLine("```csharp");
            prompt.AppendLine((await tree.GetTextAsync(cancellationToken)).ToString());
            prompt.AppendLine("```");
        }
        return prompt.ToString();
    }

    // Claude's sections as a new solution, and what could not be applied. Public for the tests.
    public static async Task<(Solution, List<string>)> ApplyReplyAsync(Solution before, string folder, Document source, string reply, CancellationToken cancellationToken)
    {
        var solution = before;
        var problems = new List<string>();

        foreach (var section in Sections(reply))
        {
            var path = Path.GetFullPath(Path.IsPathRooted(section.Path) ? section.Path : Path.Combine(folder, section.Path));
            if (!path.EndsWith(".cs", StringComparison.OrdinalIgnoreCase) || !path.StartsWith(folder, StringComparison.OrdinalIgnoreCase))
            {
                problems.Add($"{section.Path}: only .cs files in the solution folder");
                continue;
            }

            var existing = solution.Projects.SelectMany(p => p.Documents)
                .FirstOrDefault(d => string.Equals(d.FilePath, path, StringComparison.OrdinalIgnoreCase));

            if (section.IsNew)
            {
                if (existing != null || File.Exists(path))
                {
                    problems.Add($"{section.Path} already exists; change it with SEARCH/REPLACE");
                    continue;
                }
                var project = solution.Projects
                    .Where(p => p.FilePath != null && path.StartsWith(Path.GetDirectoryName(p.FilePath)! + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                    .MaxBy(p => p.FilePath!.Length);
                if (project == null)
                {
                    problems.Add($"{section.Path} is in no project");
                    continue;
                }
                var relative = Path.GetRelativePath(Path.GetDirectoryName(project.FilePath)!, Path.GetDirectoryName(path)!);
                var folders = relative == "." ? [] : relative.Split(Path.DirectorySeparatorChar);
                var added = project.AddDocument(Path.GetFileName(path), SourceText.From(section.Code), folders, path);
                added = await Formatting.FormatLikeAsync(added, source, cancellationToken);
                solution = added.Project.Solution;
                continue;
            }

            if (existing == null)
            {
                problems.Add($"{section.Path} is not a file of the solution");
                continue;
            }

            var document = solution.GetDocument(existing.Id)!;
            var original = (await document.GetTextAsync(cancellationToken)).ToString();
            var newLine = original.Contains("\r\n") ? "\r\n" : "\n";
            var text = original.Replace("\r\n", "\n");
            var applied = 0;
            foreach (var (search, replace) in Replacements(section.Code))
            {
                if (Replace(text, search, replace) is { } replaced)
                {
                    text = replaced;
                    applied++;
                }
                else
                {
                    problems.Add($"{section.Path}: could not find the SEARCH text starting with `{search.Split('\n')[0].Trim()}`");
                }
            }
            if (applied == 0)
                continue;

            var changed = document.WithText(SourceText.From(text.Replace("\n", newLine)));
            changed = await Formatting.FormatChangesAsync(changed, document, cancellationToken);
            solution = changed.Project.Solution;
        }
        return (solution, problems);
    }

    // Exactly once as written; otherwise once when indentation is ignored, then the replacement gets the
    // indentation of the lines it replaces.
    static string? Replace(string text, string search, string replace)
    {
        var first = text.IndexOf(search, StringComparison.Ordinal);
        if (search.Trim().Length == 0)
            return null;
        if (first >= 0 && text.IndexOf(search, first + 1, StringComparison.Ordinal) < 0)
            return text[..first] + replace + text[(first + search.Length)..];

        var lines = text.Split('\n');
        var wanted = search.TrimEnd('\n').Split('\n').Select(l => l.Trim()).ToArray();
        var matches = Enumerable.Range(0, Math.Max(0, lines.Length - wanted.Length + 1))
            .Where(i => wanted.Select((w, j) => lines[i + j].Trim() == w).All(x => x))
            .ToList();
        if (matches.Count != 1)
            return null;

        var at = matches[0];
        var indent = lines[at][..(lines[at].Length - lines[at].TrimStart().Length)];
        var replaceLines = replace.TrimEnd('\n').Split('\n');
        if (replace.Trim().Length == 0)
            replaceLines = [];
        var replaceIndent = replaceLines.FirstOrDefault(l => l.Trim().Length > 0) is { } l0 ? l0[..(l0.Length - l0.TrimStart().Length)] : "";
        var reindented = replaceLines.Select(l => l.StartsWith(replaceIndent) ? indent + l[replaceIndent.Length..] : l);
        return string.Join('\n', lines[..at].Concat(reindented).Concat(lines[(at + wanted.Length)..]));
    }

    // Errors the change brings: those in the projects after, that were not there before (compared without positions).
    static async Task<List<string>> NewErrorsAsync(Solution before, Solution after, CancellationToken cancellationToken)
    {
        if (after == before)
            return [];

        var result = new List<string>();
        foreach (var project in after.Projects)
        {
            var errorsAfter = await ErrorsAsync(project, cancellationToken);
            var errorsBefore = before.GetProject(project.Id) is { } old ? await ErrorsAsync(old, cancellationToken) : [];
            var remaining = errorsBefore.GroupBy(e => e.Key).ToDictionary(g => g.Key, g => g.Count());
            foreach (var error in errorsAfter)
            {
                if (remaining.TryGetValue(error.Key, out var count) && count > 0)
                {
                    remaining[error.Key] = count - 1;
                    continue;
                }
                result.Add(error.Text);
            }
        }
        return result.Take(20).ToList();
    }

    static async Task<List<(string Key, string Text)>> ErrorsAsync(Project project, CancellationToken cancellationToken)
    {
        var compilation = await project.GetCompilationAsync(cancellationToken);
        if (compilation == null)
            return [];
        return compilation.GetDiagnostics(cancellationToken)
            .Where(d => d.Severity == DiagnosticSeverity.Error)
            .Select(d =>
            {
                var file = Path.GetFileName(d.Location.SourceTree?.FilePath ?? "");
                var line = d.Location.GetLineSpan().StartLinePosition.Line + 1;
                return ($"{d.Id}|{file}|{d.GetMessage()}", $"{file}:{line} {d.Id} {d.GetMessage()}");
            })
            .ToList();
    }

    record Section(string Path, bool IsNew, string Code);

    static IEnumerable<Section> Sections(string reply)
    {
        var lines = reply.Replace("\r\n", "\n").Split('\n');
        for (var i = 0; i < lines.Length; i++)
        {
            var header = Header().Match(lines[i]);
            if (!header.Success)
                continue;

            var next = Array.FindIndex(lines, i + 1, l => Header().IsMatch(l));
            var end = next < 0 ? lines.Length : next;
            var open = Array.FindIndex(lines, i + 1, end - i - 1, l => l.TrimStart().StartsWith("```"));
            var close = Array.FindLastIndex(lines, end - 1, end - i - 1, l => l.Trim() == "```");
            if (open < 0 || close <= open)
                continue;

            yield return new Section(header.Groups[1].Value.Trim().Trim('`'), header.Groups[2].Success, string.Join('\n', lines[(open + 1)..close]) + "\n");
            i = end - 1;
        }
    }

    static IEnumerable<(string Search, string Replace)> Replacements(string code) =>
        SearchReplace().Matches(code).Select(m => (m.Groups[1].Value, m.Groups[2].Value));

    [GeneratedRegex(@"^###\s+(.+?)\s*(\(new\))?\s*$")]
    private static partial Regex Header();

    [GeneratedRegex(@"<<<<<<< SEARCH\n(.*?\n)=======\n(.*?\n?)>>>>>>> REPLACE", RegexOptions.Singleline)]
    private static partial Regex SearchReplace();
}
