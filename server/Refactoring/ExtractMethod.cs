using Ide.Server.Roslyn;
using Ide.Server.Rpc;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Editing;
using Microsoft.CodeAnalysis.Formatting;
using Microsoft.CodeAnalysis.Text;

namespace Ide.Server.Refactoring;

// Extract method on whole statements or one expression, worked out with Roslyn's data and control flow analysis:
// what is read from outside becomes a parameter, what is used after it comes back as the return value.
public static class ExtractMethod
{
    sealed record Extraction(
        SemanticModel Model,
        MemberDeclarationSyntax ContainingMember,
        IReadOnlyList<StatementSyntax> Statements,
        ExpressionSyntax? Expression,
        IReadOnlyList<ILocalOrParameter> Parameters,
        IReadOnlyList<ILocalOrParameter> Outputs,
        bool OutputsDeclaredInside,
        string ReturnType,
        // The selection ends by returning from the method it is in; the call returns what the new method returns.
        bool ReturnsFromInside,
        bool ReturnsValue,
        bool IsAsync,
        bool UsesInstance,
        bool InStaticMember);

    // A local or a parameter, by name and type as written at the new method.
    sealed record ILocalOrParameter(ISymbol Symbol, string Name, string Type);

    public static async Task<ExtractMethodAnalysis> AnalyzeAsync(Document document, TextSpan span, CancellationToken cancellationToken)
    {
        var (extraction, error) = await ExtractAsync(document, span, cancellationToken);
        if (extraction == null)
            return new ExtractMethodAnalysis(false, error, null, [], false, false);

        return new ExtractMethodAnalysis(
            true,
            null,
            extraction.ReturnType,
            extraction.Parameters.Select(p => new ExtractParameter(p.Name, p.Type)).ToList(),
            !extraction.UsesInstance,
            extraction.InStaticMember);
    }

    public static async Task<ExtractMethodResult> RunAsync(Document document, ExtractMethodRequest request, CancellationToken cancellationToken)
    {
        var (extraction, error) = await ExtractAsync(document, new TextSpan(request.Start, request.Length), cancellationToken);
        if (extraction == null)
            return new ExtractMethodResult(false, error, null, []);

        // The method as written in the preview: what it says goes, as long as it still takes the same values.
        MethodDeclarationSyntax? written = null;
        var name = request.Name.Length == 0 && !request.Apply ? "NewMethod" : request.Name;
        var order = request.ParameterOrder;
        if (request.MethodText != null)
        {
            written = SyntaxFactory.ParseMemberDeclaration(request.MethodText) as MethodDeclarationSyntax;
            if (written == null)
                return new ExtractMethodResult(false, "That is not a method", null, []);
            name = written.Identifier.Text;
            order = written.ParameterList.Parameters.Select(p => p.Identifier.Text).ToList();
        }

        if (!SyntaxFacts.IsValidIdentifier(name))
            return new ExtractMethodResult(false, $"'{name}' is not a valid method name", null, []);

        // A name the type has already gets a number, so the placeholder never clashes.
        if (written == null && extraction.ContainingMember.Parent is TypeDeclarationSyntax type)
        {
            var taken = type.Members.OfType<MethodDeclarationSyntax>().Select(m => m.Identifier.Text).ToHashSet();
            var baseName = name;
            for (var i = 2; taken.Contains(name); i++)
                name = baseName + i;
        }

        var byName = extraction.Parameters.ToDictionary(p => p.Name);
        if (order.Count != byName.Count || order.Any(n => !byName.ContainsKey(n)))
            return new ExtractMethodResult(false, $"It has to take {string.Join(", ", byName.Keys)}; their order and types can change", null, []);
        var parameters = order.Select(n => byName[n]).ToList();

        var isStatic = extraction.InStaticMember || (request.IsStatic && !extraction.UsesInstance);
        var method = written ?? BuildMethod(extraction, name, parameters, request.Visibility, isStatic);
        if (method == null)
            return new ExtractMethodResult(false, "Could not build the method", null, []);

        var newLine = await Formatting.NewLineAsync(document, cancellationToken);
        var eol = SyntaxFactory.EndOfLine(newLine);
        var marker = new SyntaxAnnotation();

        var editor = await DocumentEditor.CreateAsync(document, cancellationToken);
        editor.InsertAfter(extraction.ContainingMember, method.WithLeadingTrivia(eol).WithTrailingTrivia(eol).WithAdditionalAnnotations(Formatter.Annotation, marker));
        var callMarker = new SyntaxAnnotation();
        ReplaceSelection(editor, extraction, Call(extraction, name, parameters).Select(n => n.WithAdditionalAnnotations(callMarker)).ToList());

        var updated = await Formatting.FormatAnnotatedAsync(editor.GetChangedDocument(), cancellationToken);
        var root = await updated.GetSyntaxRootAsync(cancellationToken);
        var declaration = root!.GetAnnotatedNodes(marker).OfType<MethodDeclarationSyntax>().Single();
        var methodText = Formatting.Dedent(declaration.ToString());

        var callName = root.GetAnnotatedNodes(callMarker)
            .SelectMany(n => n.DescendantNodesAndSelf())
            .OfType<IdentifierNameSyntax>()
            .FirstOrDefault(n => n.Identifier.Text == name);
        int[] nameOffsets = callName == null ? [declaration.Identifier.SpanStart] : [declaration.Identifier.SpanStart, callName.SpanStart];

        // Each parameter with the places the new method uses it, to rename them in place too.
        var model = await updated.GetSemanticModelAsync(cancellationToken);
        var parameterOffsets = new List<IReadOnlyList<int>>();
        foreach (var parameter in declaration.ParameterList.Parameters)
        {
            var symbol = model!.GetDeclaredSymbol(parameter, cancellationToken);
            var uses = declaration.DescendantNodes()
                .OfType<IdentifierNameSyntax>()
                .Where(n => n.Identifier.Text == parameter.Identifier.Text && SymbolEqualityComparer.Default.Equals(model.GetSymbolInfo(n, cancellationToken).Symbol, symbol))
                .Select(n => n.SpanStart);
            parameterOffsets.Add([parameter.Identifier.SpanStart, .. uses]);
        }

        var edits = request.Apply ? await Formatting.EditsAsync(updated, document, cancellationToken) : [];
        return new ExtractMethodResult(true, null, methodText, edits, nameOffsets, parameterOffsets);
    }

    static async Task<(Extraction?, string?)> ExtractAsync(Document document, TextSpan span, CancellationToken cancellationToken)
    {
        var root = await document.GetSyntaxRootAsync(cancellationToken);
        var model = await document.GetSemanticModelAsync(cancellationToken);
        var text = await document.GetTextAsync(cancellationToken);
        if (root == null || model == null)
            return (null, "This file is not C#");

        var selection = Trim(text, span);
        if (selection.IsEmpty)
            return (null, "Select some code first");

        var expression = SelectedExpression(root, model, selection);
        var statements = expression == null ? SelectedStatements(root, selection) : [];
        if (expression == null && statements.Count == 0)
            return (null, "Select whole statements or one expression");

        SyntaxNode first = expression != null ? expression : statements[0];
        SyntaxNode last = expression != null ? expression : statements[^1];
        var containingMember = first.FirstAncestorOrSelf<MemberDeclarationSyntax>(m => m.Parent is TypeDeclarationSyntax);
        if (containingMember == null)
            return (null, "The selection is not inside a member of a type");

        var inside = first.Parent!.ChildNodes().SkipWhile(n => n != first).TakeWhile(n => n.SpanStart <= last.SpanStart).ToList();
        if (expression != null)
            inside = [expression];

        if (Own(inside).Any(n => n is YieldStatementSyntax))
            return (null, "The selection contains yield");

        var dataFlow = expression != null ? model.AnalyzeDataFlow(expression) : model.AnalyzeDataFlow(statements[0], statements[^1]);
        if (dataFlow is not { Succeeded: true })
            return (null, "Roslyn could not analyze the selection");

        var returnsFromInside = false;
        if (expression == null)
        {
            var controlFlow = model.AnalyzeControlFlow(statements[0], statements[^1]);
            if (controlFlow is not { Succeeded: true })
                return (null, "Roslyn could not analyze the selection");

            if (controlFlow.ExitPoints.Length > 0)
            {
                if (controlFlow.EndPointIsReachable || controlFlow.ExitPoints.Any(e => e is not ReturnStatementSyntax))
                    return (null, "The selection jumps out of itself (return, break or continue on some paths only)");
                returnsFromInside = true;
            }
        }

        var position = containingMember.SpanStart;
        string Display(ITypeSymbol type) => type.ToMinimalDisplayString(model, position);
        static ITypeSymbol? TypeOf(ISymbol symbol) => symbol switch
        {
            ILocalSymbol l => l.Type,
            IParameterSymbol p => p.Type,
            _ => null,
        };

        var declaredInside = dataFlow.VariablesDeclared.ToHashSet(SymbolEqualityComparer.Default);
        // Locals and parameters of the member itself; a primary constructor's parameters belong to the instance.
        bool OfMember(ISymbol s) =>
            s is ILocalSymbol or IParameterSymbol { IsThis: false }
            && s.Locations.Any(l => l.IsInSource && containingMember.Span.Contains(l.SourceSpan));
        var usesPrimaryConstructor = dataFlow.ReadInside.Concat(dataFlow.WrittenInside)
            .Any(s => s is IParameterSymbol { IsThis: false } && !OfMember(s));

        var parameters = dataFlow.ReadInside.Concat(dataFlow.WrittenInside)
            .Where(s => OfMember(s) && !declaredInside.Contains(s))
            .Distinct(SymbolEqualityComparer.Default)
            .OrderBy(s => FirstUse(inside, s, model))
            .Select(s => new ILocalOrParameter(s!, s!.Name, Display(TypeOf(s!)!)))
            .ToList();

        var usedAfter = dataFlow.ReadOutside.Concat(dataFlow.WrittenOutside).ToHashSet(SymbolEqualityComparer.Default);
        var outputs = returnsFromInside
            ? []
            : dataFlow.DataFlowsOut
                .Concat(declaredInside.Where(usedAfter.Contains))
                .Where(s => s is ILocalSymbol or IParameterSymbol)
                .Distinct(SymbolEqualityComparer.Default)
                .OrderBy(s => FirstUse(inside, s!, model))
                .Select(s => new ILocalOrParameter(s!, s!.Name, Display(TypeOf(s!)!)))
                .ToList();

        var outputsInside = outputs.Count(o => declaredInside.Contains(o.Symbol));
        if (outputsInside > 0 && outputsInside < outputs.Count)
            return (null, "Some of the values it hands back are declared inside the selection and some outside");

        var isAsync = Own(inside).Any(n => n is AwaitExpressionSyntax);
        var enclosing = model.GetEnclosingSymbol(first.SpanStart, cancellationToken) as IMethodSymbol;
        var inStatic = enclosing?.IsStatic == true || containingMember.Modifiers.Any(SyntaxKind.StaticKeyword);

        // The type the method itself gives back, before an async method wraps it in a Task.
        ITypeSymbol? valueType;
        string valueDisplay;
        if (expression != null)
        {
            valueType = model.GetTypeInfo(expression, cancellationToken).Type;
            if (valueType is IErrorTypeSymbol)
                return (null, "The expression has no type Roslyn understands");
            valueDisplay = valueType == null || valueType.SpecialType == SpecialType.System_Void ? "void" : Display(valueType);
        }
        else if (returnsFromInside)
        {
            valueType = enclosing == null ? null : InnerReturnType(enclosing, model.Compilation);
            valueDisplay = valueType == null ? "void" : Display(valueType);
        }
        else
        {
            valueType = null;
            valueDisplay = outputs.Count switch
            {
                0 => "void",
                1 => outputs[0].Type,
                _ => $"({string.Join(", ", outputs.Select(o => $"{o.Type} {o.Name}"))})",
            };
        }

        var returnType = valueDisplay;
        if (isAsync)
        {
            var task = model.Compilation.GetTypeByMetadataName("System.Threading.Tasks.Task")!;
            returnType = valueDisplay == "void" ? Display(task) : $"{Display(task)}<{valueDisplay}>";
        }

        return (new Extraction(
            model,
            containingMember,
            statements,
            expression,
            parameters,
            outputs,
            outputsInside > 0,
            returnType,
            returnsFromInside,
            valueDisplay != "void",
            isAsync,
            usesPrimaryConstructor || UsesInstance(inside, model, containingMember),
            inStatic), null);
    }

    static MethodDeclarationSyntax? BuildMethod(Extraction extraction, string name, IReadOnlyList<ILocalOrParameter> parameters, string visibility, bool isStatic)
    {
        var modifiers = new List<string> { visibility };
        if (isStatic) modifiers.Add("static");
        if (extraction.IsAsync) modifiers.Add("async");

        string body;
        if (extraction.Expression != null)
        {
            body = extraction.ReturnsValue ? $"return {extraction.Expression};" : $"{extraction.Expression};";
        }
        else
        {
            body = string.Concat(extraction.Statements.Select(s => s.ToFullString())).TrimEnd();
            if (extraction.Outputs.Count == 1)
                body += $"\nreturn {extraction.Outputs[0].Name};";
            else if (extraction.Outputs.Count > 1)
                body += $"\nreturn ({string.Join(", ", extraction.Outputs.Select(o => o.Name))});";
        }

        var signature = $"{string.Join(' ', modifiers)} {extraction.ReturnType} {name}({string.Join(", ", parameters.Select(p => $"{p.Type} {p.Name}"))})";
        return SyntaxFactory.ParseMemberDeclaration($"{signature}\n{{\n{body}\n}}") as MethodDeclarationSyntax;
    }

    // What replaces the selection: the call, and whatever the selection handed on to the code after it.
    static IReadOnlyList<SyntaxNode> Call(Extraction extraction, string name, IReadOnlyList<ILocalOrParameter> parameters)
    {
        var call = $"{name}({string.Join(", ", parameters.Select(p => p.Name))})";
        if (extraction.IsAsync)
            call = $"await {call}";

        if (extraction.Expression != null)
            return [SyntaxFactory.ParseExpression(call)];

        string[] statements;
        if (extraction.ReturnsFromInside)
            statements = extraction.ReturnsValue ? [$"return {call};"] : [$"{call};", "return;"];
        else if (extraction.Outputs.Count == 0)
            statements = [$"{call};"];
        else
        {
            var targets = extraction.Outputs.Count == 1
                ? extraction.Outputs[0].Name
                : $"({string.Join(", ", extraction.Outputs.Select(o => o.Name))})";
            statements = [extraction.OutputsDeclaredInside ? $"var {targets} = {call};" : $"{targets} = {call};"];
        }

        return statements.Select(s => (SyntaxNode)SyntaxFactory.ParseStatement(s)).ToList();
    }

    static void ReplaceSelection(DocumentEditor editor, Extraction extraction, IReadOnlyList<SyntaxNode> replacement)
    {
        if (extraction.Expression != null)
        {
            editor.ReplaceNode(extraction.Expression, replacement[0].WithTriviaFrom(extraction.Expression).WithAdditionalAnnotations(Formatter.Annotation));
            return;
        }

        var first = extraction.Statements[0];
        var last = extraction.Statements[^1];
        var nodes = replacement.Select(n => n.WithAdditionalAnnotations(Formatter.Annotation)).ToList();
        nodes[0] = nodes[0].WithLeadingTrivia(first.GetLeadingTrivia());
        nodes[^1] = nodes[^1].WithTrailingTrivia(last.GetTrailingTrivia());

        if (nodes.Count > 1)
            editor.InsertAfter(first, nodes.Skip(1));
        editor.ReplaceNode(first, nodes[0]);
        foreach (var statement in extraction.Statements.Skip(1))
            editor.RemoveNode(statement);
    }

    // Whitespace around a selection does not count, so a selection of whole lines works.
    static TextSpan Trim(SourceText text, TextSpan span)
    {
        var start = span.Start;
        var end = span.End;
        while (start < end && char.IsWhiteSpace(text[start])) start++;
        while (end > start && char.IsWhiteSpace(text[end - 1])) end--;
        return TextSpan.FromBounds(start, end);
    }

    static ExpressionSyntax? SelectedExpression(SyntaxNode root, SemanticModel model, TextSpan selection)
    {
        if (root.FindNode(selection, getInnermostNodeForTie: true) is not ExpressionSyntax expression || expression.Span != selection)
            return null;

        // Names of types and namespaces, and the left side of an assignment, are not values to extract.
        if (model.GetSymbolInfo(expression).Symbol is ITypeSymbol or INamespaceSymbol)
            return null;
        if (expression.Parent is AssignmentExpressionSyntax assignment && assignment.Left == expression)
            return null;
        if (expression.FirstAncestorOrSelf<BlockSyntax>() == null && expression.FirstAncestorOrSelf<ArrowExpressionClauseSyntax>() == null)
            return null;

        return expression;
    }

    // Whole statements next to each other in one block; comments around them may be part of the selection.
    static IReadOnlyList<StatementSyntax> SelectedStatements(SyntaxNode root, TextSpan selection)
    {
        foreach (var node in root.FindNode(selection).AncestorsAndSelf())
        {
            if (node is not BlockSyntax block)
                continue;

            var statements = block.Statements.Where(s => selection.Contains(s.Span)).ToList();
            if (statements.Count == 0)
                return [];

            var first = statements[0];
            var last = statements[^1];
            var startsRight = selection.Start >= first.FullSpan.Start && selection.Start <= first.SpanStart;
            var endsRight = selection.End >= last.Span.End && selection.End <= last.FullSpan.End;
            return startsRight && endsRight ? statements : [];
        }

        return [];
    }

    // The selection's own code: lambdas and local functions in it are left out, an await or yield there is theirs.
    static IEnumerable<SyntaxNode> Own(IEnumerable<SyntaxNode> nodes) =>
        nodes.SelectMany(n => n.DescendantNodesAndSelf(c => c == n || c is not (AnonymousFunctionExpressionSyntax or LocalFunctionStatementSyntax)))
            .Where(n => n is not (AnonymousFunctionExpressionSyntax or LocalFunctionStatementSyntax));

    static int FirstUse(IEnumerable<SyntaxNode> nodes, ISymbol symbol, SemanticModel model)
    {
        foreach (var name in nodes.SelectMany(n => n.DescendantNodesAndSelf()).OfType<IdentifierNameSyntax>())
        {
            if (name.Identifier.Text == symbol.Name && SymbolEqualityComparer.Default.Equals(model.GetSymbolInfo(name).Symbol, symbol))
                return name.SpanStart;
        }
        return int.MaxValue;
    }

    // Instance members used without a qualifier, or this/base: then the new method cannot be static.
    static bool UsesInstance(IEnumerable<SyntaxNode> nodes, SemanticModel model, MemberDeclarationSyntax containingMember)
    {
        foreach (var node in nodes.SelectMany(n => n.DescendantNodesAndSelf()))
        {
            if (node is ThisExpressionSyntax or BaseExpressionSyntax)
                return true;

            if (node is not SimpleNameSyntax name)
                continue;
            if (name.Parent is MemberAccessExpressionSyntax access && access.Name == name)
                continue;

            var symbol = model.GetSymbolInfo(name).Symbol;
            if (symbol is IFieldSymbol or IPropertySymbol or IEventSymbol or IMethodSymbol { MethodKind: MethodKind.Ordinary }
                && !symbol.IsStatic
                && symbol.ContainingType != null)
                return true;
        }
        return false;
    }

    // What a return statement in the enclosing method gives back: T for Task<T> in an async method, nothing for Task.
    static ITypeSymbol? InnerReturnType(IMethodSymbol method, Compilation compilation)
    {
        var type = method.ReturnType;
        if (method.ReturnsVoid)
            return null;
        if (!method.IsAsync)
            return type;

        var task = compilation.GetTypeByMetadataName("System.Threading.Tasks.Task");
        var valueTask = compilation.GetTypeByMetadataName("System.Threading.Tasks.ValueTask");
        if (SymbolEqualityComparer.Default.Equals(type, task) || SymbolEqualityComparer.Default.Equals(type, valueTask))
            return null;
        return type is INamedTypeSymbol { TypeArguments.Length: 1 } named ? named.TypeArguments[0] : type;
    }
}
