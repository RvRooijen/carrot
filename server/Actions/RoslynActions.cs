using System.Reflection;
using Ide.Server.Refactoring;
using Ide.Server.Rpc;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CodeActions;
using Microsoft.CodeAnalysis.CodeFixes;
using Microsoft.CodeAnalysis.CodeRefactorings;
using Microsoft.CodeAnalysis.Text;

namespace Ide.Server.Actions;

// Roslyn's own quick fixes and refactorings, the ones Visual Studio has under Ctrl+. (add using, implement
// interface, convert to LINQ, ...). They are internal classes in the Features assemblies, found by their export
// attribute. Every Alt+Enter lists them anew; one is worked out when it is previewed or chosen.
public sealed class RoslynActions(Proposals proposals)
{
    public const string Prefix = "roslyn:";

    // Ours do these better, or they only change how code is written down (wrapping, string and number notation).
    static readonly HashSet<string> Excluded =
    [
        "ExtractMethodCodeRefactoringProvider",
        "MoveTypeCodeRefactoringProvider",
        "CSharpAddFileBannerCodeRefactoringProvider",
        "CSharpWrappingCodeRefactoringProvider",
        "ConvertBetweenRegularAndVerbatimStringCodeRefactoringProvider",
        "ConvertBetweenRegularAndVerbatimInterpolatedStringCodeRefactoringProvider",
        "ConvertStringToRawStringCodeRefactoringProvider",
        "ConvertRegularStringToInterpolatedStringRefactoringProvider",
        "CSharpConvertNumericLiteralCodeRefactoringProvider",
        "CSharpReplaceDocCommentTextWithTagCodeRefactoringProvider",
    ];

    static readonly Lazy<(CodeFixProvider[] Fixes, CodeRefactoringProvider[] Refactorings)> Providers = new(Load);

    sealed class Listed(Document document, CodeAction action)
    {
        public Document Document => document;
        public CodeAction Action => action;
        public Task<Solution?>? After;
    }

    readonly Lock gate = new();
    Dictionary<string, Listed> listed = [];
    int nextId;

    public async Task<(IReadOnlyList<ActionInfo> Fixes, IReadOnlyList<ActionInfo> Refactorings)> ListAsync(
        Document document, TextSpan span, CancellationToken cancellationToken)
    {
        var (fixProviders, refactoringProviders) = Providers.Value;
        var model = await document.GetSemanticModelAsync(cancellationToken);
        var text = await document.GetTextAsync(cancellationToken);
        var lines = TextSpan.FromBounds(text.Lines.GetLineFromPosition(span.Start).Start, text.Lines.GetLineFromPosition(span.End).End);
        var diagnostics = model!.GetDiagnostics(lines, cancellationToken)
            .Where(d => d.Severity >= DiagnosticSeverity.Warning)
            .Where(d => span.IsEmpty ? d.Location.SourceSpan.IntersectsWith(span.Start) : d.Location.SourceSpan.IntersectsWith(span))
            .ToList();

        var fixes = await Task.WhenAll(diagnostics.SelectMany(d => fixProviders
            .Where(p => p.FixableDiagnosticIds.Contains(d.Id))
            .Select(p => Collect(p, register => p.RegisterCodeFixesAsync(new CodeFixContext(document, d, (a, _) => register(a), cancellationToken))))));
        var refactorings = await Task.WhenAll(refactoringProviders
            .Select(p => Collect(p, register => p.ComputeRefactoringsAsync(new CodeRefactoringContext(document, span, register, cancellationToken)))));

        var next = new Dictionary<string, Listed>();
        var result = (Describe(fixes), Describe(refactorings));
        lock (gate)
            listed = next;
        return result;

        IReadOnlyList<ActionInfo> Describe(IEnumerable<List<CodeAction>> found)
        {
            var infos = new List<ActionInfo>();
            var seen = new HashSet<(string, string?)>();
            foreach (var (title, detail, action) in found.SelectMany(l => l).SelectMany(a => Flatten(a, null)))
            {
                if (!seen.Add((title, detail)))
                    continue;
                var id = Prefix + Interlocked.Increment(ref nextId);
                next[id] = new Listed(document, action);
                infos.Add(new ActionInfo(id, title, detail));
            }
            return infos;
        }
    }

    // The change as a proposal: shown beside the menu (keep false), or to apply (keep true).
    public async Task<ChangeProposal> ProposeAsync(string id, bool keep, CancellationToken cancellationToken)
    {
        Listed? item;
        lock (gate)
            listed.TryGetValue(id, out item);
        if (item == null)
            return Proposals.Refused("That action is gone");

        Task<Solution?> after;
        lock (gate)
            after = item.After ??= ChangedSolutionAsync(item);
        if (await after is not { } changed)
            return Proposals.Refused($"{item.Action.Title} does not change code here");

        return await proposals.ProposeAsync(item.Document.Project.Solution, changed, item.Document.Id, item.Action.Title, null, [], cancellationToken, keep: keep);
    }

    static async Task<Solution?> ChangedSolutionAsync(Listed item)
    {
        var operations = await item.Action.GetOperationsAsync(CancellationToken.None);
        if (operations.OfType<ApplyChangesOperation>().FirstOrDefault() is not { } apply)
            return null;

        // A new file Roslyn adds (Generate type) can come without a path: next to the project, in its folders.
        var solution = apply.ChangedSolution;
        foreach (var id in solution.GetChanges(item.Document.Project.Solution).GetProjectChanges().SelectMany(p => p.GetAddedDocuments()))
        {
            var document = solution.GetDocument(id)!;
            if (document.FilePath == null && Path.GetDirectoryName(document.Project.FilePath) is { } directory)
                solution = solution.WithDocumentFilePath(id, Path.Combine([directory, .. document.Folders, document.Name]));
        }
        return solution;
    }

    // Nested ones (Convert to LINQ, call form) are shown as their own items, with the group after them.
    static IEnumerable<(string Title, string? Detail, CodeAction Action)> Flatten(CodeAction action, string? parent)
    {
        if (action is CodeActionWithOptions)
            return [];
        if (action.NestedActions.IsDefaultOrEmpty)
            return [(action.Title, parent, action)];
        return action.NestedActions.SelectMany(n => Flatten(n, action.Title));
    }

    // A provider that throws is left out, the others still show.
    static async Task<List<CodeAction>> Collect(object provider, Func<Action<CodeAction>, Task> run)
    {
        var found = new List<CodeAction>();
        try
        {
            await run(a =>
            {
                lock (found)
                    found.Add(a);
            });
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            Console.Error.WriteLine($"{provider.GetType().Name}: {e.Message}");
        }
        return found;
    }

    static (CodeFixProvider[], CodeRefactoringProvider[]) Load()
    {
        var types = new[] { "Microsoft.CodeAnalysis.Features", "Microsoft.CodeAnalysis.CSharp.Features" }
            .SelectMany(name => Assembly.Load(name).GetTypes())
            .Where(t => !t.IsAbstract && !Excluded.Contains(t.Name))
            .ToList();

        var fixes = types
            .Where(t => t.GetCustomAttributes<ExportCodeFixProviderAttribute>().Any(a => a.Languages.Contains(LanguageNames.CSharp)))
            .Select(Create).OfType<CodeFixProvider>().ToArray();
        var refactorings = types
            .Where(t => t.GetCustomAttributes<ExportCodeRefactoringProviderAttribute>().Any(a => a.Languages.Contains(LanguageNames.CSharp)))
            .Select(Create).OfType<CodeRefactoringProvider>().ToArray();
        return (fixes, refactorings);
    }

    // Their importing constructors take nothing.
    static object? Create(Type type)
    {
        try
        {
            return type.GetConstructor(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance, Type.EmptyTypes)?.Invoke(null);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine($"{type.Name}: {e.Message}");
            return null;
        }
    }
}
