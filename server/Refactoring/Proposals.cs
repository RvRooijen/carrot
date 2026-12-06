using Ide.Server.Roslyn;
using Ide.Server.Rpc;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis;

namespace Ide.Server.Refactoring;

// A change across files as a proposal: the solution before and after, shown as a preview, written only when
// applied. Added documents become new files, removed ones are deleted. One proposal waits at a time.
public sealed class Proposals(WorkspaceState workspace)
{
    sealed record Pending(int Id, Solution Before, Solution After, DocumentId? Source, string Message, Action? OnApplied);

    Pending? pending;
    int nextId;

    public async Task<ChangeProposal> ProposeAsync(
        Solution before,
        Solution after,
        DocumentId? source,
        string message,
        string? note,
        IReadOnlyList<Usage> usages,
        CancellationToken cancellationToken,
        IReadOnlyList<Usage>? removed = null,
        IReadOnlyList<CleanupSuggestion>? suggestions = null,
        IReadOnlyList<CleanupSuggestion>? lines = null,
        IReadOnlyList<string>? emptyFiles = null,
        bool removeEmptyFiles = true,
        Action? onApplied = null,
        bool keep = true)
    {
        var changes = after.GetChanges(before).GetProjectChanges().ToList();

        var newFiles = new List<NewFilePreview>();
        foreach (var id in changes.SelectMany(p => p.GetAddedDocuments()))
        {
            var document = after.GetDocument(id)!;
            newFiles.Add(new NewFilePreview(document.FilePath!, (await document.GetTextAsync(cancellationToken)).ToString()));
        }

        var changed = new List<FileChangePreview>();
        foreach (var id in changes.SelectMany(p => p.GetChangedDocuments()))
        {
            var beforeText = (await before.GetDocument(id)!.GetTextAsync(cancellationToken)).ToString();
            var afterText = (await after.GetDocument(id)!.GetTextAsync(cancellationToken)).ToString();
            changed.Add(new FileChangePreview(after.GetDocument(id)!.FilePath!, LineDiff.Of(beforeText, afterText)));
        }

        var deleted = changes.SelectMany(p => p.GetRemovedDocuments()).Select(id => before.GetDocument(id)!.FilePath!).ToList();

        // Not kept, it is only to look at (the preview beside Alt+Enter) and leaves the waiting one alone.
        var id2 = keep ? Interlocked.Increment(ref nextId) : 0;
        if (keep)
            pending = new Pending(id2, before, after, source, message, onApplied);
        return new ChangeProposal(true, note, id2, newFiles, changed, deleted, usages, removed, suggestions, lines, emptyFiles, removeEmptyFiles);
    }

    // Writes what was proposed, if the code did not change since. Files open in the app get edits; the
    // others are written here.
    public async Task<MultiFileResult> ApplyAsync(ApplyProposalRequest request)
    {
        if (pending is not { } found || found.Id != request.ProposalId)
            return Failed("That proposal is gone");
        pending = null;
        if (workspace.Solution is not { } current)
            return Failed("No solution open");

        // Work done meanwhile (a proposal can be worked out in the background) is kept: the proposal goes on
        // top of it, unless both changed the same lines.
        var target = current == found.Before ? found.After : await RebaseAsync(found.Before, found.After, current);
        if (target == null)
            return Failed("The same code changed since the preview; run it again");
        var proposal = found with { Before = current, After = target };

        var changes = proposal.After.GetChanges(proposal.Before).GetProjectChanges().ToList();
        var openPaths = request.OpenPaths.ToHashSet(StringComparer.OrdinalIgnoreCase);
        var openFileEdits = new List<FileEdits>();
        var writtenFiles = new List<WrittenFile>();

        var created = new List<string>();
        var deleted = new List<DeletedFile>();
        var sourceMoved = false;

        foreach (var id in changes.SelectMany(p => p.GetChangedDocuments()))
        {
            var before = proposal.Before.GetDocument(id)!;
            var after = proposal.After.GetDocument(id)!;

            // A file that got another name (a renamed type): the old one goes, the new one comes.
            if (!string.Equals(before.FilePath, after.FilePath, StringComparison.OrdinalIgnoreCase))
            {
                deleted.Add(new DeletedFile(before.FilePath!, (await before.GetTextAsync()).ToString()));
                File.Delete(before.FilePath!);
                await File.WriteAllTextAsync(after.FilePath!, (await after.GetTextAsync()).ToString());
                created.Add(after.FilePath!);
                sourceMoved |= id == proposal.Source;
                continue;
            }

            if (id == proposal.Source)
                continue;
            if (openPaths.Contains(after.FilePath!))
            {
                openFileEdits.Add(new FileEdits(after.FilePath!, await Formatting.EditsAsync(after, before, CancellationToken.None)));
                continue;
            }
            var beforeText = (await before.GetTextAsync()).ToString();
            var afterText = (await after.GetTextAsync()).ToString();
            await File.WriteAllTextAsync(after.FilePath!, afterText);
            writtenFiles.Add(new WrittenFile(after.FilePath!, beforeText, afterText));
        }

        foreach (var id in changes.SelectMany(p => p.GetAddedDocuments()))
        {
            var document = proposal.After.GetDocument(id)!;
            await File.WriteAllTextAsync(document.FilePath!, (await document.GetTextAsync()).ToString());
            created.Add(document.FilePath!);
        }

        foreach (var id in changes.SelectMany(p => p.GetRemovedDocuments()))
        {
            var document = proposal.Before.GetDocument(id)!;
            deleted.Add(new DeletedFile(document.FilePath!, (await document.GetTextAsync()).ToString()));
            File.Delete(document.FilePath!);
        }

        var edits = !sourceMoved && proposal.Source is { } source && proposal.After.GetDocument(source) is { } sourceAfter
            ? await Formatting.EditsAsync(sourceAfter, proposal.Before.GetDocument(source)!, CancellationToken.None)
            : [];
        workspace.Replace(proposal.After);
        try
        {
            found.OnApplied?.Invoke();
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
        }
        return new MultiFileResult(true, proposal.Message, edits, openFileEdits, created, workspace.Describe(), writtenFiles, deleted);
    }

    // The change from before to after, made to current instead; null when it does not fit. Public for the tests.
    public static async Task<Solution?> RebaseAsync(Solution proposedBefore, Solution proposedAfter, Solution current)
    {
        var proposal = (Before: proposedBefore, After: proposedAfter);
        var target = current;
        var changes = proposal.After.GetChanges(proposal.Before).GetProjectChanges().ToList();

        foreach (var id in changes.SelectMany(p => p.GetChangedDocuments()))
        {
            var before = proposal.Before.GetDocument(id)!;
            var after = proposal.After.GetDocument(id)!;
            if (current.GetDocument(id) is not { } now)
                return null;
            var beforeText = await before.GetTextAsync();
            var nowText = await now.GetTextAsync();

            if (!string.Equals(before.FilePath, after.FilePath, StringComparison.OrdinalIgnoreCase))
            {
                if (!nowText.ContentEquals(beforeText))
                    return null;
                target = target.WithDocumentText(id, await after.GetTextAsync()).WithDocumentFilePath(id, after.FilePath).WithDocumentName(id, after.Name);
                continue;
            }

            var merged = Merge(beforeText, LineDiff.Changes(beforeText, nowText), LineDiff.Changes(beforeText, await after.GetTextAsync()));
            if (merged == null)
                return null;
            target = target.WithDocumentText(id, merged);
        }

        foreach (var id in changes.SelectMany(p => p.GetAddedDocuments()))
        {
            var document = proposal.After.GetDocument(id)!;
            if (target.GetProject(id.ProjectId) == null || target.GetDocument(id) != null)
                return null;
            target = target.AddDocument(id, document.Name, await document.GetTextAsync(), document.Folders, document.FilePath);
        }

        foreach (var id in changes.SelectMany(p => p.GetRemovedDocuments()))
        {
            if (current.GetDocument(id) is not { } now || !(await now.GetTextAsync()).ContentEquals(await proposal.Before.GetDocument(id)!.GetTextAsync()))
                return null;
            target = target.RemoveDocument(id);
        }
        return target;
    }

    // Both sets of changes on the original text, as long as none of them touch the same place.
    static Microsoft.CodeAnalysis.Text.SourceText? Merge(
        Microsoft.CodeAnalysis.Text.SourceText original,
        IReadOnlyList<Microsoft.CodeAnalysis.Text.TextChange> ours,
        IReadOnlyList<Microsoft.CodeAnalysis.Text.TextChange> theirs)
    {
        foreach (var a in ours)
            foreach (var b in theirs)
                if (a.Span.Start <= b.Span.End && b.Span.Start <= a.Span.End)
                    return null;
        return original.WithChanges(ours.Concat(theirs).OrderBy(c => c.Span.Start));
    }

    public void Discard() => pending = null;

    public static ChangeProposal Refused(string message) => new(false, message, 0, [], [], [], []);

    static MultiFileResult Failed(string message) => new(false, message, [], [], [], null);
}
