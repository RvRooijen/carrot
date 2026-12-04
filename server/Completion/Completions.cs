using Ide.Server.Rpc;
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
    sealed record Kept(int Id, Document Document, Microsoft.CodeAnalysis.Completion.CompletionList List);

    Kept? last;
    int nextId;

    public async Task<CompletionList> GetAsync(Document document, int offset, string? triggerCharacter, CancellationToken cancellationToken)
    {
        var service = CompletionService.GetService(document);
        if (service == null)
            return new CompletionList(0, offset, 0, []);

        var trigger = triggerCharacter is { Length: 1 }
            ? CompletionTrigger.CreateInsertionTrigger(triggerCharacter[0])
            : CompletionTrigger.Invoke;
        var list = await service.GetCompletionsAsync(document, offset, trigger, cancellationToken: cancellationToken);

        var id = Interlocked.Increment(ref nextId);
        last = new Kept(id, document, list);

        var items = list.ItemsList.Select(item => new CompletionEntry(
            item.DisplayTextPrefix + item.DisplayText,
            item.DisplayTextSuffix.Length > 0 ? item.DisplayTextSuffix : null,
            item.InlineDescription.Length > 0 ? item.InlineDescription : null,
            Kind(item.Tags),
            item.FilterText,
            item.SortText,
            item.Rules.MatchPriority > MatchPriority.Default)).ToList();

        return new CompletionList(id, list.Span.Start, list.Span.Length, items);
    }

    public async Task<CompletionDetails> DetailsAsync(int listId, int index, CancellationToken cancellationToken)
    {
        if (last is not { } kept || kept.Id != listId || index < 0 || index >= kept.List.ItemsList.Count)
            return new CompletionDetails(null, null, []);

        var service = CompletionService.GetService(kept.Document)!;
        var item = kept.List.ItemsList[index];

        var description = await service.GetDescriptionAsync(kept.Document, item, cancellationToken: cancellationToken);
        var change = await service.GetChangeAsync(kept.Document, item, cancellationToken: cancellationToken);

        // The part of the change on the item's own span is what gets typed; the rest goes elsewhere in the file.
        var span = kept.List.Span;
        string? insertText = null;
        var additional = new List<TextEdit>();
        foreach (var textChange in change.TextChanges)
        {
            if (textChange.Span.IntersectsWith(span) || textChange.Span.Start == span.Start)
                insertText = InsertTextFor(textChange, span, await kept.Document.GetTextAsync(cancellationToken));
            else
                additional.Add(new TextEdit(textChange.Span.Start, textChange.Span.Length, textChange.NewText ?? ""));
        }

        return new CompletionDetails(description?.Text, insertText, additional);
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
