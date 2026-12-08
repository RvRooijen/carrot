using System.Text;
using System.Text.RegularExpressions;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.FindSymbols;
using Microsoft.CodeAnalysis.Text;

namespace Ide.Server.Workspace;

// Between a .razor or .cshtml file and the C# the Razor generator makes of it. The generated code says with #line where
// each piece of C# is in the Razor file, which is how a position in one is found in the other.
public sealed partial class RazorSource(WorkspaceState workspace)
{
    public sealed record Place(string Path, int Offset, int Length, SourceText Text);

    (Solution Base, List<(DocumentId Id, string Text)> Edits, Solution Result)? last;

    public static bool IsRazor(string path) =>
        path.EndsWith(".razor", StringComparison.OrdinalIgnoreCase) || path.EndsWith(".cshtml", StringComparison.OrdinalIgnoreCase);

    // The solution with the Razor files as they are in the editor. The workspace itself only has them as saved.
    public async Task<Solution?> SolutionAsync(CancellationToken cancellationToken)
    {
        if (workspace.Solution is not { } solution)
            return null;

        var edits = new List<(DocumentId Id, string Text)>();
        foreach (var (path, text) in workspace.EditedLooseFiles().Where(f => IsRazor(f.Path)))
        {
            foreach (var id in solution.GetDocumentIdsWithFilePath(path))
            {
                if (solution.GetAdditionalDocument(id) is { } document && (await document.GetTextAsync(cancellationToken)).ToString() != text)
                    edits.Add((id, text));
            }
        }
        if (edits.Count == 0)
            return solution;

        // The same one again when nothing changed, as Roslyn keeps what it compiled with it.
        if (last is { } known && known.Base == solution && known.Edits.SequenceEqual(edits))
            return known.Result;

        var result = edits.Aggregate(solution, (s, edit) => s.WithAdditionalDocumentText(edit.Id, SourceText.From(edit.Text, Encoding.UTF8)));
        last = (solution, edits, result);
        return result;
    }

    // The C# generated from a Razor file; null when the generator did not run.
    public static async Task<Document?> GeneratedAsync(Project project, string path, CancellationToken cancellationToken)
    {
        foreach (var document in await project.GetSourceGeneratedDocumentsAsync(cancellationToken))
        {
            if (string.Equals(SourceOf(await document.GetTextAsync(cancellationToken)), path, StringComparison.OrdinalIgnoreCase))
                return document;
        }
        return null;
    }

    // The code generated from a Razor file as it is in the editor. ToRazor: where a span of it is in the file, null for
    // what the generator wrote around the person's own code.
    public sealed record Mapping(Document Generated, SourceText Text, Func<TextSpan, TextSpan?> ToRazor);

    public async Task<Mapping?> MappingAsync(string path, CancellationToken cancellationToken)
    {
        if (await SolutionAsync(cancellationToken) is not { } solution || AdditionalDocument(solution, path) is not { } razor)
            return null;
        if (await GeneratedAsync(razor.Project, path, cancellationToken) is not { } generated)
            return null;

        var text = await razor.GetTextAsync(cancellationToken);
        var tree = (await generated.GetSyntaxTreeAsync(cancellationToken))!;
        return new Mapping(generated, text, span => MappedSpan(tree.GetLocation(span), path, text));
    }

    // Document and Position are in the generated code, Span is the name in the Razor file.
    public sealed record SymbolInRazor(Document Document, ISymbol Symbol, int Position, TextSpan Span);

    public static async Task<SymbolInRazor?> SymbolAtAsync(Solution solution, string path, int offset, CancellationToken cancellationToken)
    {
        var razor = AdditionalDocument(solution, path);
        var generated = razor == null ? null : await GeneratedAsync(razor.Project, path, cancellationToken);
        if (razor == null || generated == null)
            return null;

        var text = await razor.GetTextAsync(cancellationToken);
        var root = (await generated.GetSyntaxRootAsync(cancellationToken))!;
        var candidates = root.DescendantTokens()
            .Where(t => t.IsKind(SyntaxKind.IdentifierToken))
            .Select(t => (Token: t, Span: MappedSpan(t.GetLocation(), path, text)))
            .Where(c => c.Span is { } span && span.Start <= offset && offset <= span.End)
            // Right after a name counts as on it, but not when another one starts there.
            .OrderByDescending(c => c.Span!.Value.Contains(offset));

        foreach (var (token, span) in candidates)
        {
            if (await SymbolFinder.FindSymbolAtPositionAsync(generated, token.SpanStart, cancellationToken) is { } symbol)
                return new SymbolInRazor(generated, symbol, token.SpanStart, span!.Value);
        }

        var tag = ComponentTag().Matches(text.ToString()).Select(m => m.Groups["name"]).FirstOrDefault(n => n.Success && n.Index <= offset && offset <= n.Index + n.Length);
        return tag != null && await ComponentAsync(generated, tag.Value, cancellationToken) is { } component
            ? new SymbolInRazor(generated, component, 0, new TextSpan(tag.Index, tag.Length))
            : null;
    }

    // The same place in the generated code, also between names; null in markup. Only for code that is complete enough for
    // Razor to keep it, see CodeAtAsync.
    public static async Task<(Document Document, int Position)?> PositionAsync(Solution solution, string path, int offset, CancellationToken cancellationToken)
    {
        var razor = AdditionalDocument(solution, path);
        var generated = razor == null ? null : await GeneratedAsync(razor.Project, path, cancellationToken);
        if (razor == null || generated == null)
            return null;

        var text = await razor.GetTextAsync(cancellationToken);
        var code = await generated.GetTextAsync(cancellationToken);
        var root = (await generated.GetSyntaxRootAsync(cancellationToken))!;
        var before = root.DescendantTokens()
            .Select(t => (t.SpanStart, Mapped: MappedSpan(t.GetLocation(), path, text)))
            .Where(t => t.Mapped is { Length: > 0 } mapped && mapped.Start <= offset)
            .OrderByDescending(t => t.Mapped!.Value.Start);

        foreach (var (start, mapped) in before)
        {
            // Code is copied as it is, so what is between that token and the cursor has to be the same.
            var length = offset - mapped!.Value.Start;
            if (start + length <= code.Length && code.ToString(new TextSpan(start, length)) == text.ToString(new TextSpan(mapped.Value.Start, length)))
                return (generated, start + length);
            if (mapped.Value.End < offset)
                return null;
        }
        return null;
    }

    // Whether a token of the generated code is the person's own, and not what the generator put around it.
    public static async Task<Func<SyntaxToken, bool>> IsWrittenAsync(Solution solution, string path, CancellationToken cancellationToken)
    {
        var text = AdditionalDocument(solution, path) is { } razor ? await razor.GetTextAsync(cancellationToken) : null;
        return token => text != null && MappedSpan(token.GetLocation(), path, text) != null;
    }

    // A tag has no #line; the generated code has it as OpenComponent<Namespace.Name>.
    static async Task<ISymbol?> ComponentAsync(Document generated, string tag, CancellationToken cancellationToken)
    {
        var root = (await generated.GetSyntaxRootAsync(cancellationToken))!;
        var model = (await generated.GetSemanticModelAsync(cancellationToken))!;
        return root.DescendantNodes()
            .OfType<GenericNameSyntax>()
            .Where(n => n.Identifier.Text == "OpenComponent" && n.TypeArgumentList.Arguments.Count == 1)
            .Select(n => model.GetSymbolInfo(n.TypeArgumentList.Arguments[0], cancellationToken).Symbol as INamedTypeSymbol)
            .FirstOrDefault(type => type != null && IsNamed(type, tag))?
            .OriginalDefinition;
    }

    // The tags of a component in the Razor file that a location in generated code came from.
    public static async Task<IReadOnlyList<Place>> TagsAsync(Solution solution, Location location, INamedTypeSymbol component, CancellationToken cancellationToken)
    {
        if (location.SourceTree is not { } tree
            || SourceOf(await tree.GetTextAsync(cancellationToken)) is not { } path
            || AdditionalDocument(solution, path) is not { } razor)
            return [];

        var text = await razor.GetTextAsync(cancellationToken);
        return ComponentTag().Matches(text.ToString())
            .Where(m => !m.Value.StartsWith("</") && m.Groups["name"].Success && IsNamed(component, m.Groups["name"].Value))
            .Select(m => new Place(razor.FilePath!, m.Groups["name"].Index, m.Groups["name"].Length, text))
            .ToList();
    }

    // A tag can have (part of) the namespace in front.
    static bool IsNamed(INamedTypeSymbol type, string tag) =>
        $".{type.ContainingNamespace.ToDisplayString()}.{type.Name}".EndsWith("." + tag, StringComparison.Ordinal);

    // Position is where the word at the cursor is in the generated code; WordStart and WordLength are in the Razor file.
    public sealed record CodePosition(Document Document, int Position, int WordStart, int WordLength, string RazorText);

    const string Placeholder = "__ide_cursor";

    // For completion: the generated code with a placeholder for the word that is being typed, as Razor leaves out what is
    // not finished (the dot of `@order.`). null when the cursor is in markup instead of C#.
    public async Task<CodePosition?> CodeAtAsync(string path, int offset, CancellationToken cancellationToken)
    {
        if (await SolutionAsync(cancellationToken) is not { } solution || AdditionalDocument(solution, path) is not { } razor)
            return null;

        var text = (await razor.GetTextAsync(cancellationToken)).ToString();
        var start = Math.Clamp(offset, 0, text.Length);
        var end = start;
        while (start > 0 && SyntaxFacts.IsIdentifierPartCharacter(text[start - 1]))
            start--;
        while (end < text.Length && SyntaxFacts.IsIdentifierPartCharacter(text[end]))
            end++;
        if (start < end && char.IsDigit(text[start]))
            return null;

        var changed = SourceText.From(text[..start] + Placeholder + text[end..], Encoding.UTF8);
        var project = solution.WithAdditionalDocumentText(razor.Id, changed).GetProject(razor.Project.Id)!;
        if (await GeneratedAsync(project, path, cancellationToken) is not { } generated)
            return null;

        var root = (await generated.GetSyntaxRootAsync(cancellationToken))!;
        foreach (var token in root.DescendantTokens().Where(t => t.ValueText == Placeholder))
        {
            if (MappedSpan(token.GetLocation(), path, changed)?.Start == start)
                return new CodePosition(generated, token.SpanStart, start, end - start, text);
        }
        return null;
    }

    // Where a location is for the person: in generated code that is the Razor file, or null for what only the generator
    // wrote. A component's class is the Razor file as a whole.
    public static async Task<Place?> PlaceAsync(Solution solution, Location location, CancellationToken cancellationToken)
    {
        if (location.SourceTree is not { } tree)
            return null;

        var source = await tree.GetTextAsync(cancellationToken);
        if (SourceOf(source) is not { } path)
            return ProjectFiles.IsBuildOutput(tree.FilePath) ? null : new Place(tree.FilePath, location.SourceSpan.Start, location.SourceSpan.Length, source);
        if (AdditionalDocument(solution, path) is not { } razor)
            return null;

        var text = await razor.GetTextAsync(cancellationToken);
        if (MappedSpan(location, path, text) is { } span)
            return new Place(razor.FilePath!, span.Start, span.Length, text);

        var node = (await tree.GetRootAsync(cancellationToken)).FindToken(location.SourceSpan.Start).Parent;
        return node is ClassDeclarationSyntax ? new Place(razor.FilePath!, 0, 0, text) : null;
    }

    static TextDocument? AdditionalDocument(Solution solution, string path) =>
        solution.GetDocumentIdsWithFilePath(path).Select(id => solution.GetAdditionalDocument(id)).FirstOrDefault(d => d != null);

    // Generated code starts with #pragma checksum "path of the Razor file".
    static string? SourceOf(SourceText generated)
    {
        const string start = "#pragma checksum \"";
        foreach (var line in generated.Lines.Take(5).Select(l => l.ToString()))
        {
            if (line.StartsWith(start, StringComparison.Ordinal) && line.IndexOf('"', start.Length) is > 0 and var end && IsRazor(line[start.Length..end]))
                return line[start.Length..end];
        }
        return null;
    }

    // Only when the same text is there: code the generator put around the person's own maps to somewhere near it.
    static TextSpan? MappedSpan(Location location, string path, SourceText razor)
    {
        var mapped = location.GetMappedLineSpan();
        if (!mapped.HasMappedPath || !string.Equals(mapped.Path, path, StringComparison.OrdinalIgnoreCase) || mapped.StartLinePosition.Line >= razor.Lines.Count)
            return null;

        var start = razor.Lines[mapped.StartLinePosition.Line].Start + mapped.StartLinePosition.Character;
        var span = new TextSpan(start, location.SourceSpan.Length);
        return span.End <= razor.Length && razor.ToString(span) == location.SourceTree!.GetText().ToString(location.SourceSpan) ? span : null;
    }

    // Comments match too, without a name, so that the tags in them do not.
    [GeneratedRegex(@"@\*[\s\S]*?\*@|<!--[\s\S]*?-->|(?<!\w)</?(?<name>[A-Z][\w.]*)")]
    private static partial Regex ComponentTag();
}
