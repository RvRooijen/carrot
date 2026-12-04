using Ide.Server.Rpc;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Editing;
using Microsoft.CodeAnalysis.FindSymbols;

namespace Ide.Server.Refactoring;

// Safe delete (Ctrl+R D, as in Rider): removes a type, member, parameter or local. The lines that use it are
// offered to go along, ticked: a statement that uses it, a field, property or method of its type, a parameter of
// its type (with its arguments), `: IFoo` on an implementing class. What such a line declared (a local, a field)
// is followed the same way, a few levels deep. An unticked line stays and breaks; so does a use that is not a
// line of its own (an expression body, an attribute). Files left without types go too, unless that is unticked.
public sealed class SafeDelete(Proposals proposals)
{
    const int MaxDepth = 4;

    // The nodes to take out, by document, in the solution as it is now.
    sealed class Removals(Solution solution)
    {
        readonly Dictionary<DocumentId, List<SyntaxNode>> nodes = [];
        // What goes for certain: the declarations, and arguments of a deleted parameter.
        public List<Usage> Places { get; } = [];

        public bool Covers(DocumentId document, SyntaxNode node) =>
            nodes.TryGetValue(document, out var list) && list.Any(n => n.FullSpan.Contains(node.Span));

        public async Task AddAsync(DocumentId document, SyntaxNode node, CancellationToken cancellationToken, bool listed = true)
        {
            if (Covers(document, node))
                return;
            var list = nodes.TryGetValue(document, out var existing) ? existing : nodes[document] = [];
            list.RemoveAll(n => node.FullSpan.Contains(n.Span));
            list.Add(node);
            if (listed)
                Places.Add(await LocationAsync(solution.GetDocument(document)!, node.SpanStart, cancellationToken));
        }

        public async Task<Solution> ApplyAsync(CancellationToken cancellationToken)
        {
            var editor = new SolutionEditor(solution);
            foreach (var (document, list) in nodes)
            {
                var documentEditor = await editor.GetDocumentEditorAsync(document, cancellationToken);
                foreach (var node in list)
                    documentEditor.RemoveNode(node, SyntaxRemoveOptions.KeepUnbalancedDirectives);
            }
            return editor.GetChangedSolution();
        }
    }

    public async Task<ChangeProposal> ProposeAsync(
        Solution solution, Document document, ISymbol symbol, SafeDeleteRequest request, CancellationToken cancellationToken)
    {
        var alsoDelete = request.AlsoDelete ?? [];
        var keep = (request.Keep ?? []).ToHashSet();
        symbol = symbol.OriginalDefinition;
        if (!symbol.Locations.Any(l => l.IsInSource))
            return Proposals.Refused($"{symbol.Name} is not in this solution");
        if (symbol is IMethodSymbol { MethodKind: not (MethodKind.Ordinary or MethodKind.Constructor) } or INamespaceSymbol)
            return Proposals.Refused($"{symbol.Name} cannot be deleted this way");

        // The suggestions chosen to go along, found again by their id.
        var compilation = await document.Project.GetCompilationAsync(cancellationToken);
        var along = alsoDelete
            .Select(id => DocumentationCommentId.GetFirstSymbolForDeclarationId(id, compilation!))
            .OfType<ISymbol>()
            .ToList();

        var removals = new Removals(solution);
        var breaks = new List<Usage>();
        var lines = new List<CleanupSuggestion>();
        var done = new HashSet<ISymbol>(SymbolEqualityComparer.Default);
        var queue = new Queue<(ISymbol Symbol, int Depth)>(along.Prepend(symbol).Select(s => (s, 0)));

        while (queue.TryDequeue(out var item))
        {
            var (target, depth) = item;
            if (!done.Add(target))
                continue;

            foreach (var reference in target.DeclaringSyntaxReferences)
            {
                var doc = solution.GetDocument(reference.SyntaxTree);
                if (doc != null)
                    await removals.AddAsync(doc.Id, Removable(await reference.GetSyntaxAsync(cancellationToken)), cancellationToken);
            }

            if (target is IParameterSymbol { ContainingSymbol: IMethodSymbol method } parameter)
                await RemoveArgumentsAsync(solution, removals, method, parameter, cancellationToken);

            foreach (var location in (await SymbolFinder.FindReferencesAsync(target, solution, cancellationToken)).SelectMany(r => r.Locations))
            {
                if (location.IsImplicit || !location.Location.IsInSource || ProjectFiles.IsBuildOutput(location.Document.FilePath ?? ""))
                    continue;
                var root = await location.Document.GetSyntaxRootAsync(cancellationToken);
                var node = root!.FindNode(location.Location.SourceSpan, getInnermostNodeForTie: true);
                if (removals.Covers(location.Document.Id, node))
                    continue;

                var model = await location.Document.GetSemanticModelAsync(cancellationToken);
                var (line, declared) = LineOf(node, model!, cancellationToken);
                if (line == null || depth >= MaxDepth)
                {
                    breaks.Add(await LocationAsync(location.Document, node.SpanStart, cancellationToken));
                    continue;
                }

                // A line is offered with a tick; one that was unticked stays, and breaks.
                var id = $"{location.Document.FilePath}:{line.SpanStart}:{line.Span.Length}";
                if (lines.Any(l => l.Id == id))
                    continue;
                var place = await LocationAsync(location.Document, line.SpanStart, cancellationToken);
                var kept = keep.Contains(id);
                lines.Add(new CleanupSuggestion(id, place.LineText.Trim(), place, !kept));
                if (kept)
                {
                    breaks.Add(await LocationAsync(location.Document, node.SpanStart, cancellationToken));
                    continue;
                }

                await removals.AddAsync(location.Document.Id, line, cancellationToken, listed: false);
                foreach (var next in declared)
                    queue.Enqueue((next.OriginalDefinition, depth + 1));
            }
        }

        // A use found through one symbol may be inside a line another one took out after all.
        var left = new List<Usage>();
        foreach (var usage in breaks)
        {
            var id = solution.GetDocumentIdsWithFilePath(usage.Path).FirstOrDefault();
            var root = id == null ? null : await solution.GetDocument(id)!.GetSyntaxRootAsync(cancellationToken);
            if (id == null || root == null || !removals.Covers(id, root.FindToken(usage.Offset).Parent!))
                left.Add(usage);
        }

        var after = await removals.ApplyAsync(cancellationToken);
        var suggestions = await SuggestionsAsync(solution, after, symbol, along, cancellationToken);
        var emptied = await EmptiedFilesAsync(solution, after, cancellationToken);
        if (request.RemoveEmptyFiles)
            foreach (var id in emptied)
                after = after.RemoveDocument(id);

        var kind = symbol switch
        {
            INamedTypeSymbol type => type.TypeKind.ToString().ToLowerInvariant(),
            _ => symbol.Kind.ToString().ToLowerInvariant(),
        };
        var note = left.Count == 0 ? null : $"{left.Count} use{(left.Count == 1 ? " stays" : "s stay")} and will break";
        return await proposals.ProposeAsync(
            solution, after, document.Id, $"Deleted {kind} {symbol.Name}", note, left, cancellationToken,
            removals.Places, suggestions, lines, emptied.Select(id => solution.GetDocument(id)!.FilePath!).ToList(), request.RemoveEmptyFiles);
    }

    // The line a use is on, as something that can go as a whole, and what that line declared (to follow).
    // Null when the use is part of something that cannot go on its own.
    static (SyntaxNode? Line, IReadOnlyList<ISymbol> Declared) LineOf(SyntaxNode node, SemanticModel model, CancellationToken cancellationToken)
    {
        // `scale: 4` names a parameter in a call: that argument goes with its parameter.
        if (node.Parent is NameColonSyntax { Parent: ArgumentSyntax argument })
            return (argument, []);

        foreach (var ancestor in node.AncestorsAndSelf())
        {
            switch (ancestor)
            {
                case StatementSyntax statement when statement.Parent is BlockSyntax or SwitchSectionSyntax or GlobalStatementSyntax:
                    var declared = statement is LocalDeclarationStatementSyntax local
                        ? local.Declaration.Variables.Select(v => model.GetDeclaredSymbol(v, cancellationToken)).OfType<ISymbol>().ToList()
                        : [];
                    return (statement.Parent is GlobalStatementSyntax global ? global : statement, declared);

                case ParameterSyntax parameter when parameter.Type?.Span.Contains(node.Span) == true:
                    return (parameter, model.GetDeclaredSymbol(parameter, cancellationToken) is { } p ? [p] : []);

                case BaseFieldDeclarationSyntax field:
                    return (field, field.Declaration.Variables.Select(v => model.GetDeclaredSymbol(v, cancellationToken)).OfType<ISymbol>().ToList());

                case PropertyDeclarationSyntax or EventDeclarationSyntax or IndexerDeclarationSyntax:
                    return (ancestor, model.GetDeclaredSymbol(ancestor, cancellationToken) is { } member ? [member] : []);

                case MethodDeclarationSyntax method when method.ReturnType.Span.Contains(node.Span):
                    return (method, model.GetDeclaredSymbol(method, cancellationToken) is { } m ? [m] : []);

                case UsingDirectiveSyntax usingDirective:
                    return (usingDirective, []);

                // `: IFoo` on a class that implements it: the base type goes, the class stays.
                case BaseTypeSyntax baseType when baseType.Parent is BaseListSyntax list:
                    return (list.Types.Count == 1 ? list : baseType, []);

                // Anything else at member level or above: the use is part of a declaration that stays.
                case MemberDeclarationSyntax or ArrowExpressionClauseSyntax or BaseListSyntax or AttributeSyntax:
                    return (null, []);
            }
        }
        return (null, []);
    }

    // Private members that only the deleted code used: unused once it is gone, so worth deleting along.
    // Those already chosen stay in the list, ticked.
    static async Task<IReadOnlyList<CleanupSuggestion>> SuggestionsAsync(
        Solution before, Solution after, ISymbol deleted, IReadOnlyList<ISymbol> along, CancellationToken cancellationToken)
    {
        var candidates = new List<ISymbol>();
        foreach (var target in along.Prepend(deleted))
        {
            foreach (var reference in target.DeclaringSyntaxReferences)
            {
                var node = await reference.GetSyntaxAsync(cancellationToken);
                var doc = before.GetDocument(reference.SyntaxTree);
                var model = doc == null ? null : await doc.GetSemanticModelAsync(cancellationToken);
                if (model == null)
                    continue;
                candidates.AddRange(node.DescendantNodes()
                    .OfType<IdentifierNameSyntax>()
                    .Select(n => model.GetSymbolInfo(n, cancellationToken).Symbol?.OriginalDefinition)
                    .OfType<ISymbol>()
                    .Where(s => s is IMethodSymbol { MethodKind: MethodKind.Ordinary } or IFieldSymbol or IPropertySymbol or IEventSymbol
                        && s.DeclaredAccessibility == Accessibility.Private
                        && s.Locations.Any(l => l.IsInSource)
                        && !SymbolEqualityComparer.Default.Equals(s, deleted)));
            }
        }

        var suggestions = new List<CleanupSuggestion>();
        var chosen = along.Select(DocumentationCommentId.CreateDeclarationId).ToHashSet();
        foreach (var candidate in candidates.Distinct(SymbolEqualityComparer.Default))
        {
            var id = DocumentationCommentId.CreateDeclarationId(candidate!);
            if (id == null)
                continue;

            // Still used once the deletion is done? Then it is not a candidate (unless it was chosen already).
            var included = chosen.Contains(id);
            if (!included)
            {
                var project = after.GetDocument(before.GetDocument(candidate!.Locations[0].SourceTree!)!.Id)?.Project;
                var compilation = project == null ? null : await project.GetCompilationAsync(cancellationToken);
                var current = compilation == null ? null : DocumentationCommentId.GetFirstSymbolForDeclarationId(id, compilation);
                if (current == null)
                    continue;
                var references = await SymbolFinder.FindReferencesAsync(current, after, cancellationToken);
                if (references.SelectMany(r => r.Locations).Any(l => !l.IsImplicit))
                    continue;
            }

            var location = candidate!.Locations.First(l => l.IsInSource);
            var doc = before.GetDocument(location.SourceTree!)!;
            suggestions.Add(new CleanupSuggestion(
                id,
                candidate.ToDisplayString(SymbolDisplayFormat.MinimallyQualifiedFormat),
                await LocationAsync(doc, location.SourceSpan.Start, cancellationToken),
                included));
        }
        return suggestions;
    }

    static async Task<Usage> LocationAsync(Document document, int offset, CancellationToken cancellationToken)
    {
        var text = await document.GetTextAsync(cancellationToken);
        var line = text.Lines.GetLineFromPosition(offset);
        var lineText = line.ToString();
        var indent = lineText.Length - lineText.TrimStart().Length;
        return new Usage(document.FilePath!, offset, line.LineNumber + 1, indent, lineText.Trim().Length, lineText, true);
    }

    // The node to take out: a whole field or local declaration when it declares only this one variable.
    static SyntaxNode Removable(SyntaxNode node) => node switch
    {
        VariableDeclaratorSyntax { Parent: VariableDeclarationSyntax { Variables.Count: 1, Parent: { } holder } } => holder,
        _ => node,
    };

    static async Task RemoveArgumentsAsync(Solution solution, Removals removals, IMethodSymbol method, IParameterSymbol parameter, CancellationToken cancellationToken)
    {
        var references = await SymbolFinder.FindReferencesAsync(method, solution, cancellationToken);
        foreach (var location in references.SelectMany(r => r.Locations))
        {
            var root = await location.Document.GetSyntaxRootAsync(cancellationToken);
            var node = root!.FindNode(location.Location.SourceSpan);
            var arguments = node.FirstAncestorOrSelf<InvocationExpressionSyntax>()?.ArgumentList
                ?? node.FirstAncestorOrSelf<BaseObjectCreationExpressionSyntax>()?.ArgumentList;
            if (arguments == null)
                continue;

            var argument = arguments.Arguments.FirstOrDefault(a => a.NameColon?.Name.Identifier.Text == parameter.Name)
                ?? (parameter.Ordinal < arguments.Arguments.Count && arguments.Arguments.Take(parameter.Ordinal + 1).All(a => a.NameColon == null)
                    ? arguments.Arguments[parameter.Ordinal]
                    : null);
            if (argument != null)
                await removals.AddAsync(location.Document.Id, argument, cancellationToken);
        }
    }

    // Files that had types and are left without any code.
    static async Task<IReadOnlyList<DocumentId>> EmptiedFilesAsync(Solution before, Solution after, CancellationToken cancellationToken)
    {
        var emptied = new List<DocumentId>();
        foreach (var id in after.GetChanges(before).GetProjectChanges().SelectMany(p => p.GetChangedDocuments()).ToList())
        {
            var root = await after.GetDocument(id)!.GetSyntaxRootAsync(cancellationToken);
            var hadTypes = (await before.GetDocument(id)!.GetSyntaxRootAsync(cancellationToken))!.DescendantNodes().OfType<BaseTypeDeclarationSyntax>().Any();
            var hasCode = root!.DescendantNodes().Any(n => n is MemberDeclarationSyntax and not BaseNamespaceDeclarationSyntax || n is GlobalStatementSyntax);
            if (hadTypes && !hasCode)
                emptied.Add(id);
        }
        return emptied;
    }
}
