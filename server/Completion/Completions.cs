using Ide.Server.Rpc;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.Completion;
using Microsoft.CodeAnalysis.Tags;
using Microsoft.CodeAnalysis.Text;
using CompletionList = Ide.Server.Rpc.CompletionList;

namespace Ide.Server.Completion;

// IntelliSense from Roslyn's own completion service, the one Visual Studio uses. The last list is kept, so the
// details of an item (its documentation, and what accepting it changes, like adding a using) can be asked for
// when it is selected instead of for every item up front.
public sealed class Completions
{
    sealed record Kept(int Id, Document Document, IReadOnlyList<CompletionItem> Items, TextSpan Span, RazorSource.CodePosition? Razor);

    Kept? last;
    int nextId;

    public Task<CompletionList> GetAsync(Document document, int offset, string? triggerCharacter, CancellationToken cancellationToken) =>
        GetAsync(document, offset, triggerCharacter, null, cancellationToken);

    // In the C# of a Razor file: asked of the generated code, with the span in the Razor file.
    public async Task<CompletionList> GetAsync(RazorSource.CodePosition code, string? triggerCharacter, CancellationToken cancellationToken)
    {
        // The @ itself is not in the generated code.
        var trigger = triggerCharacter == "@" ? null : triggerCharacter;
        var list = await GetAsync(code.Document, code.Position, trigger, code, cancellationToken);
        return list with { SpanStart = code.WordStart, SpanLength = code.WordLength };
    }

    async Task<CompletionList> GetAsync(Document document, int offset, string? triggerCharacter, RazorSource.CodePosition? razor, CancellationToken cancellationToken)
    {
        var service = CompletionService.GetService(document);
        if (service == null)
            return new CompletionList(0, offset, 0, []);

        var trigger = triggerCharacter is { Length: 1 }
            ? CompletionTrigger.CreateInsertionTrigger(triggerCharacter[0])
            : CompletionTrigger.Invoke;

        // The editor asks on every character that might open a list (a space after `new`, `<` in a doc comment);
        // Roslyn knows whether one does here.
        if (trigger.Kind == CompletionTriggerKind.Insertion
            && !service.ShouldTriggerCompletion(await document.GetTextAsync(cancellationToken), offset, trigger))
            return new CompletionList(0, offset, 0, []);

        var list = await service.GetCompletionsAsync(document, offset, trigger, cancellationToken: cancellationToken);

        var id = Interlocked.Increment(ref nextId);
        // The names the Razor generator uses for itself are of no use to anyone else.
        var kept = razor == null ? list.ItemsList : list.ItemsList.Where(i => !i.DisplayText.StartsWith("__")).ToList();
        last = new Kept(id, document, kept, list.Span, razor);

        // A list that only suggests (the name of a new variable, a lambda parameter) is no reason to replace what is typed.
        var suggesting = list.SuggestionModeItem != null;
        var items = kept.Select(item => new CompletionEntry(
            item.DisplayTextPrefix + item.DisplayText,
            item.DisplayTextSuffix.Length > 0 ? item.DisplayTextSuffix : null,
            item.InlineDescription.Length > 0 ? item.InlineDescription : null,
            Kind(item.Tags),
            item.FilterText,
            item.SortText,
            item.Rules.MatchPriority > MatchPriority.Default,
            suggesting ? null : CommitCharacters(item))).ToList();

        return new CompletionList(id, list.Span.Start, list.Span.Length, items);
    }

    public async Task<CompletionDetails> DetailsAsync(int listId, int index, CancellationToken cancellationToken)
    {
        if (last is not { } kept || kept.Id != listId || index < 0 || index >= kept.Items.Count)
            return new CompletionDetails(null, null, []);

        var service = CompletionService.GetService(kept.Document)!;
        var item = kept.Items[index];

        var description = await service.GetDescriptionAsync(kept.Document, item, cancellationToken: cancellationToken);
        var change = await service.GetChangeAsync(kept.Document, item, cancellationToken: cancellationToken);

        // The part of the change on the item's own span is what gets typed; the rest goes elsewhere in the file.
        var span = kept.Span;
        string? insertText = null;
        var additional = new List<TextEdit>();
        TextEdit? modifiers = null;
        foreach (var textChange in change.TextChanges)
        {
            if (kept.Razor != null && textChange.Span.Start < span.Start && textChange.Span.End >= span.End)
            {
                var before = (await kept.Document.GetTextAsync(cancellationToken)).ToString(TextSpan.FromBounds(textChange.Span.Start, span.Start));
                if (RazorEdits.Override(before, textChange.NewText ?? "", kept.Razor.WordStart) is var (text, edit))
                    (insertText, modifiers) = (text, edit);
            }
            else if (textChange.Span.IntersectsWith(span) || textChange.Span.Start == span.Start)
                insertText = InsertTextFor(textChange, span, await kept.Document.GetTextAsync(cancellationToken));
            else
                additional.Add(new TextEdit(textChange.Span.Start, textChange.Span.Length, textChange.NewText ?? ""));
        }

        if (kept.Razor != null)
            additional = [.. RazorEdits.Usings(additional, kept.Razor.RazorText), .. modifiers == null ? Array.Empty<TextEdit>() : [modifiers]];
        return new CompletionDetails(description?.Text, insertText, additional);
    }

    // Fewer than Visual Studio: no space and no operators, those too often end a name that is not in the list.
    const string DefaultCommitCharacters = ".,;()[]";

    static string? CommitCharacters(CompletionItem item)
    {
        if (item.Rules.SelectionBehavior == CompletionItemSelectionBehavior.SoftSelection || item.Tags.Contains(WellKnownTags.Snippet))
            return null;

        var characters = DefaultCommitCharacters;
        foreach (var rule in item.Rules.CommitCharacterRules)
        {
            if (rule.Kind is CharacterSetModificationKind.Remove or CharacterSetModificationKind.Replace)
                characters = string.Concat(characters.Where(c => rule.Kind == CharacterSetModificationKind.Remove ? !rule.Characters.Contains(c) : rule.Characters.Contains(c)));
        }
        return characters.Length > 0 ? characters : null;
    }

    // A change can reach a little beyond the span (an override that also replaces the modifier before it);
    // then the text in front of the span is part of what it writes, which the editor cannot replace from here.
    static string? InsertTextFor(TextChange change, TextSpan span, SourceText text)
    {
        if (change.Span.Start != span.Start || change.Span.End < span.End)
            return null;
        var after = text.ToString(TextSpan.FromBounds(span.End, change.Span.End));
        return change.NewText is { } newText && newText.EndsWith(after) ? newText[..^after.Length] : change.NewText;
    }

    static string Kind(IEnumerable<string> tags)
    {
        foreach (var tag in tags)
        {
            switch (tag)
            {
                case WellKnownTags.Method or WellKnownTags.ExtensionMethod: return "method";
                case WellKnownTags.Property: return "property";
                case WellKnownTags.Field: return "field";
                case WellKnownTags.Event: return "event";
                case WellKnownTags.Local or WellKnownTags.Parameter or WellKnownTags.RangeVariable: return "variable";
                case WellKnownTags.Constant: return "constant";
                case WellKnownTags.Class: return "class";
                case WellKnownTags.Structure: return "struct";
                case WellKnownTags.Interface: return "interface";
                case WellKnownTags.Enum: return "enum";
                case WellKnownTags.EnumMember: return "enumMember";
                case WellKnownTags.Delegate: return "function";
                case WellKnownTags.TypeParameter: return "typeParameter";
                case WellKnownTags.Namespace: return "module";
                case WellKnownTags.Keyword: return "keyword";
                case WellKnownTags.Snippet: return "snippet";
            }
        }
        return "text";
    }
}
