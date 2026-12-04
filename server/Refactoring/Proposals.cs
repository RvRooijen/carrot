using Ide.Server.Roslyn;
using Ide.Server.Rpc;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis;

namespace Ide.Server.Refactoring;

// A change across files as a proposal: the solution before and after, shown as a preview, written only when
// applied. Added documents become new files, removed ones are deleted. One proposal waits at a time.
public sealed class Proposals(WorkspaceState workspace)
{
    sealed record Pending(int Id, Solution Before, Solution After, DocumentId? Source, string Message);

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
        bool removeEmptyFiles = true)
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

        var id2 = Interlocked.Increment(ref nextId);
        pending = new Pending(id2, before, after, source, message);
        return new ChangeProposal(true, note, id2, newFiles, changed, deleted, usages, removed, suggestions, lines, emptyFiles, removeEmptyFiles);
    }

    // Writes what was proposed, if the code did not change since. Files open in the app get edits; the
    // others are written here.
    public async Task<MultiFileResult> ApplyAsync(ApplyProposalRequest request)
    {
        if (pending is not { } proposal || proposal.Id != request.ProposalId)
            return Failed("That proposal is gone");
        pending = null;
        if (workspace.Solution != proposal.Before)
            return Failed("The code changed since the preview; run it again");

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
        return new MultiFileResult(true, proposal.Message, edits, openFileEdits, created, workspace.Describe(), writtenFiles, deleted);
    }

    public void Discard() => pending = null;

    public static ChangeProposal Refused(string message) => new(false, message, 0, [], [], [], []);

    static MultiFileResult Failed(string message) => new(false, message, [], [], [], null);
}
