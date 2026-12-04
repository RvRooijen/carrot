using System.Text.RegularExpressions;
using Ide.Server.Claude;
using Ide.Server.Roslyn;
using Ide.Server.Rpc;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Formatting;
using Microsoft.CodeAnalysis.Text;

namespace Ide.Server.Refactoring;

// Create dependency: the person writes `_exporterFactory.Create(format)` before it exists. Claude writes the
// interface and class from how it is used and from the code around it; Roslyn injects it and registers it.
// First as a proposal to look at, then applied.
public sealed partial class CreateDependency(ClaudeCli claude, WorkspaceState workspace)
{
    const string SystemPrompt = """
        You create a dependency that C# code already uses but that does not exist yet.

        You get the file that uses it, every place it is used, what Roslyn could tell about the types there, and the contracts of the types involved. Write the interface and one class that implements it.

        Rules:
        - Reply with exactly two ```csharp code blocks: first the complete file with the interface, then the complete file with the class. Use the namespace you are given, file-scoped, and the usings they need.
        - The interface has exactly the members that are used, with parameter and return types that fit how they are used.
        - The class does the work the way the code in the given file does it now, for example the switch or the `new` calls the new member replaces. Only use types and members that exist in the given code or in .NET.
        - The class may take constructor parameters for what it needs, of types that exist.
        - No comments that explain what you did.
        """;

    // A proposal waits here until it is applied or another one replaces it.
    sealed record Pending(int Id, Solution Before, Solution After, DocumentId Source, IReadOnlyList<(string Path, string Text)> NewFiles, string Message);

    Pending? pending;
    int nextId;

    // Works it all out, writes nothing: the person sees the result first.
    public async Task<DependencyProposal> ProposeAsync(CreateDependencyRequest request, CancellationToken cancellationToken)
    {
        var document = workspace.GetDocument(request.Path);
        var target = await DependencyTarget.FindAsync(document, request.Offset, cancellationToken);
        if (target == null)
            return Refused("There is no unknown dependency at the cursor");

        var interfaceName = request.InterfaceName.Trim();
        if (!SyntaxFacts.IsValidIdentifier(interfaceName) || interfaceName.Length < 2)
            return Refused($"'{interfaceName}' is not a valid name");
        var className = interfaceName.Length > 1 && interfaceName[0] == 'I' && char.IsUpper(interfaceName[1]) ? interfaceName[1..] : interfaceName + "Implementation";

        var folder = Path.GetDirectoryName(document.FilePath)!;
        var interfacePath = Path.Combine(folder, interfaceName + ".cs");
        var classPath = Path.Combine(folder, className + ".cs");
        if (File.Exists(interfacePath) || File.Exists(classPath))
            return Refused($"{interfaceName}.cs or {className}.cs already exists");

        var model = (await document.GetSemanticModelAsync(cancellationToken))!;
        var consumer = model.GetDeclaredSymbol(target.Type, cancellationToken)!;
        var ns = consumer.ContainingNamespace.IsGlobalNamespace ? null : consumer.ContainingNamespace.ToDisplayString();

        var reply = await claude.RunAsync(SystemPrompt, await PromptAsync(document, model, target, interfaceName, className, ns, cancellationToken), folder, cancellationToken);
        var blocks = CodeBlock().Matches(reply).Select(m => m.Groups[1].Value.Trim() + "\n").ToList();
        if (blocks.Count < 2)
            return Refused("Claude did not return an interface and a class");
        if (!Declares(blocks[0], interfaceName) || !Declares(blocks[1], className))
            return Refused($"Claude's answer does not declare {interfaceName} and {className}");

        // The new files join the project, so the injection and registration below can bind to them,
        // formatted the way the file they are next to is.
        var before = document.Project.Solution;
        var project = before.GetProject(document.Project.Id)!;
        var withInterface = project.AddDocument(interfaceName + ".cs", SourceText.From(blocks[0]), document.Folders, interfacePath);
        withInterface = await Formatting.FormatLikeAsync(withInterface, document, cancellationToken);
        var withClass = withInterface.Project.AddDocument(className + ".cs", SourceText.From(blocks[1]), document.Folders, classPath);
        withClass = await Formatting.FormatLikeAsync(withClass, document, cancellationToken);
        var solution = withClass.Project.Solution;

        var injected = await InjectAsync(solution.GetDocument(document.Id)!, target, interfaceName, cancellationToken);
        solution = injected.Project.Solution;

        var registered = await RegisterAsync(solution, consumer, interfaceName, className, cancellationToken);
        solution = registered ?? solution;

        var newFiles = new List<(string Path, string Text)>
        {
            (interfacePath, (await solution.GetDocument(withInterface.Id)!.GetTextAsync(cancellationToken)).ToString()),
            (classPath, (await solution.GetDocument(withClass.Id)!.GetTextAsync(cancellationToken)).ToString()),
        };

        var changes = new List<FileChangePreview>();
        foreach (var id in ChangedDocuments(before, solution))
        {
            var beforeText = (await before.GetDocument(id)!.GetTextAsync(cancellationToken)).ToString();
            var afterText = (await solution.GetDocument(id)!.GetTextAsync(cancellationToken)).ToString();
            changes.Add(new FileChangePreview(solution.GetDocument(id)!.FilePath!, LineDiff.Of(beforeText, afterText)));
        }

        var message = registered != null
            ? $"Created {interfaceName} and {className}, injected and registered"
            : $"Created {interfaceName} and {className} and injected it; no DI registration found to put it next to";
        var id2 = Interlocked.Increment(ref nextId);
        pending = new Pending(id2, before, solution, document.Id, newFiles, message);
        return new DependencyProposal(true, registered == null ? "No DI registration found to put it next to" : null, id2, newFiles.Select(f => new NewFilePreview(f.Path, f.Text)).ToList(), changes);
    }

    // Writes what was proposed, if nothing changed in the meantime.
    public async Task<MultiFileResult> ApplyAsync(ApplyProposalRequest request)
    {
        if (pending is not { } proposal || proposal.Id != request.ProposalId)
            return Failed("That proposal is gone");
        pending = null;
        if (workspace.Solution != proposal.Before)
            return Failed("The code changed since the preview; run it again");

        var openPaths = request.OpenPaths.ToHashSet(StringComparer.OrdinalIgnoreCase);
        var openFileEdits = new List<FileEdits>();
        var writtenFiles = new List<WrittenFile>();
        foreach (var id in ChangedDocuments(proposal.Before, proposal.After))
        {
            if (id == proposal.Source)
                continue;
            var before = proposal.Before.GetDocument(id)!;
            var after = proposal.After.GetDocument(id)!;
            if (openPaths.Contains(after.FilePath!))
            {
                openFileEdits.Add(new FileEdits(after.FilePath!, await Formatting.EditsAsync(after, before, CancellationToken.None)));
            }
            else
            {
                var beforeText = (await before.GetTextAsync()).ToString();
                var afterText = (await after.GetTextAsync()).ToString();
                await File.WriteAllTextAsync(after.FilePath!, afterText);
                writtenFiles.Add(new WrittenFile(after.FilePath!, beforeText, afterText));
            }
        }

        foreach (var (path, text) in proposal.NewFiles)
            await File.WriteAllTextAsync(path, text);

        var edits = await Formatting.EditsAsync(proposal.After.GetDocument(proposal.Source)!, proposal.Before.GetDocument(proposal.Source)!, CancellationToken.None);
        workspace.Replace(proposal.After);
        return new MultiFileResult(true, proposal.Message, edits, openFileEdits, proposal.NewFiles.Select(f => f.Path).ToList(), workspace.Describe(), writtenFiles);
    }

    public void Discard() => pending = null;

    static IEnumerable<DocumentId> ChangedDocuments(Solution before, Solution after) =>
        after.GetChanges(before).GetProjectChanges().SelectMany(p => p.GetChangedDocuments());

    static DependencyProposal Refused(string message) => new(false, message, 0, [], []);

    async Task<string> PromptAsync(Document document, SemanticModel model, DependencyTarget target, string interfaceName, string className, string? ns, CancellationToken cancellationToken)
    {
        var text = await document.GetTextAsync(cancellationToken);
        var usages = target.Usages.Select(u => $"- line {text.Lines.GetLineFromPosition(u.SpanStart).LineNumber + 1}: {Describe(u, model)}");

        var types = target.Usages
            .Select(u => u.Parent?.Parent)
            .OfType<InvocationExpressionSyntax>()
            .SelectMany(i => i.ArgumentList.Arguments)
            .Select(a => model.GetTypeInfo(a.Expression, cancellationToken).Type)
            .OfType<ITypeSymbol>();
        var consumer = model.GetDeclaredSymbol(target.Type, cancellationToken)!;
        var tree = await document.GetSyntaxTreeAsync(cancellationToken);
        var contracts = Contracts.Collect([.. types, .. Contracts.SignatureTypes(consumer)], tree!);

        var prompt = $"""
            Create `{interfaceName}` and the class `{className}` that implements it, in namespace {ns ?? "(global)"}.
            In {consumer.Name} it is used as `{target.Name}`:
            {string.Join("\n", usages)}

            File {Path.GetFileName(document.FilePath)}:
            ```csharp
            {text}
            ```
            """;

        if (contracts.Length > 0)
            prompt += $"""


                Contracts of the types involved:
                ```csharp
                {contracts}
                ```
                """;
        return prompt;
    }

    // `Create(format)` with format a Format, and what the result is assigned to or passed into, as far as Roslyn knows.
    static string Describe(IdentifierNameSyntax usage, SemanticModel model)
    {
        var access = (MemberAccessExpressionSyntax)usage.Parent!;
        if (access.Parent is InvocationExpressionSyntax invocation && invocation.Expression == access)
        {
            var arguments = invocation.ArgumentList.Arguments.Select(a =>
                $"{a.Expression} ({model.GetTypeInfo(a.Expression).Type?.ToDisplayString() ?? "unknown type"})");
            return $"`{invocation}`: calls {access.Name} with [{string.Join(", ", arguments)}]{Expected(invocation, model)}";
        }
        return $"`{access}`: reads {access.Name}{Expected(access, model)}";
    }

    static string Expected(ExpressionSyntax expression, SemanticModel model) => expression.Parent switch
    {
        ExpressionStatementSyntax => ", result not used",
        EqualsValueClauseSyntax { Parent: VariableDeclaratorSyntax { Parent: VariableDeclarationSyntax declaration } } when !declaration.Type.IsVar
            => $", assigned to a {model.GetTypeInfo(declaration.Type).Type?.ToDisplayString()}",
        ReturnStatementSyntax => $", returned from a method that returns {(model.GetEnclosingSymbol(expression.SpanStart) as IMethodSymbol)?.ReturnType.ToDisplayString()}",
        _ => "",
    };

    // A field (or a primary constructor parameter) for it, filled from the constructor.
    static async Task<Document> InjectAsync(Document document, DependencyTarget target, string interfaceName, CancellationToken cancellationToken)
    {
        var root = (await document.GetSyntaxRootAsync(cancellationToken))!;
        var newLine = await Formatting.NewLineAsync(document, cancellationToken);
        var type = root.DescendantNodes().OfType<TypeDeclarationSyntax>().First(t => t.SpanStart == target.Type.SpanStart);
        var parameterName = char.ToLowerInvariant(target.Bare[0]) + target.Bare[1..];
        var parameter = SyntaxFactory.Parameter(SyntaxFactory.Identifier(parameterName)).WithType(SyntaxFactory.ParseTypeName(interfaceName + " "));
        var newType = type;

        if (type.ParameterList != null)
        {
            newType = newType.WithParameterList(type.ParameterList.AddParameters(parameter.WithAdditionalAnnotations(Formatter.Annotation)));
            if (target.Name != parameterName)
                newType = AddFirst(newType, $"private readonly {interfaceName} {target.Name} = {parameterName};", newLine);
        }
        else
        {
            var assignTo = target.Name == parameterName ? $"this.{target.Name}" : target.Name;
            var constructor = type.Members.OfType<ConstructorDeclarationSyntax>()
                .Where(c => !c.Modifiers.Any(SyntaxKind.StaticKeyword))
                .OrderByDescending(c => c.ParameterList.Parameters.Count)
                .FirstOrDefault();

            if (constructor is { Body: not null })
            {
                var updated = constructor
                    .WithParameterList(constructor.ParameterList.AddParameters(parameter.WithAdditionalAnnotations(Formatter.Annotation)))
                    .WithBody(constructor.Body.AddStatements(SyntaxFactory.ParseStatement($"{assignTo} = {parameterName};").WithAdditionalAnnotations(Formatter.Annotation)));
                newType = newType.ReplaceNode(newType.Members.OfType<ConstructorDeclarationSyntax>().First(c => c.SpanStart == constructor.SpanStart), updated);
            }
            else if (constructor == null)
            {
                newType = AddFirst(newType, $"public {type.Identifier.Text}({interfaceName} {parameterName}) {{ {assignTo} = {parameterName}; }}", newLine);
            }
            else
            {
                throw new InvalidOperationException("The constructor has an expression body; give it a block body first");
            }
            newType = AddFirst(newType, $"private readonly {interfaceName} {target.Name};", newLine);
        }

        var newRoot = root.ReplaceNode(type, newType);
        return await Formatting.FormatAnnotatedAsync(document.WithSyntaxRoot(newRoot), cancellationToken);
    }

    // At the top of the type, with a blank line before what follows.
    static TypeDeclarationSyntax AddFirst(TypeDeclarationSyntax type, string member, string newLine)
    {
        var eol = SyntaxFactory.EndOfLine(newLine);
        var declaration = SyntaxFactory.ParseMemberDeclaration(member)!
            .WithTrailingTrivia(eol, eol)
            .WithAdditionalAnnotations(Formatter.Annotation);
        return type.WithMembers(type.Members.Insert(0, declaration));
    }

    static async Task<Solution?> RegisterAsync(Solution solution, INamedTypeSymbol consumer, string interfaceName, string className, CancellationToken cancellationToken)
    {
        var anchor = await DependencyRegistration.FindAsync(solution, consumer, cancellationToken);
        if (anchor == null)
            return null;

        // A copy of the anchor's line with other types, put in as text right after it: same indentation, nothing else moved.
        var document = solution.GetDocument(anchor.Document.Id)!;
        var text = await document.GetTextAsync(cancellationToken);
        var line = text.Lines.GetLineFromPosition(anchor.Statement.SpanStart);
        var indentation = text.ToString(TextSpan.FromBounds(line.Start, anchor.Statement.SpanStart));
        var newLine = await Formatting.NewLineAsync(document, cancellationToken);
        var registration = $"{indentation}{anchor.Receiver}.{anchor.Lifetime}<{interfaceName}, {className}>();{newLine}";

        var end = text.Lines.GetLineFromPosition(anchor.Statement.Span.End).EndIncludingLineBreak;
        return document.WithText(text.WithChanges(new TextChange(new TextSpan(end, 0), registration))).Project.Solution;
    }

    static bool Declares(string code, string name) =>
        CSharpSyntaxTree.ParseText(code).GetRoot().DescendantNodes().OfType<BaseTypeDeclarationSyntax>().Any(t => t.Identifier.Text == name);

    static MultiFileResult Failed(string message) => new(false, message, [], [], [], null);

    [GeneratedRegex(@"```(?:csharp|cs|c#)?[ \t]*\r?\n(.*?)```", RegexOptions.Singleline)]
    private static partial Regex CodeBlock();
}
