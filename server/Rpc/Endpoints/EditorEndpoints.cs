using Ide.Server.Actions;
using Ide.Server.Common;
using Ide.Server.Editor;
using Ide.Server.Triggers;
using Ide.Server.Refactoring;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.Text;

namespace Ide.Server.Rpc.Endpoints;

// The symbol under the cursor and its Alt+Enter actions.
public sealed class EditorEndpoints(
    WorkspaceState workspace,
    SymbolLocator locator,
    IEnumerable<ISymbolAction> actions,
    IEnumerable<ITypingTrigger> triggers,
    UserRequests requests,
    RazorSource razor,
    RoslynActions roslynActions) : IRpcEndpoint
{
    public async Task<SymbolInfo?> GetSymbolAt(PositionRequest request)
    {
        if (await locator.SymbolAtAsync(request.Path, request.Offset) is not var (_, symbol, span))
            return null;

        return new SymbolInfo(
            symbol.Name,
            DescribeKind(symbol),
            symbol.ToDisplayString(SymbolDisplayFormat.CSharpErrorMessageFormat),
            span.Start,
            span.Length);
    }

    // Roslyn's fixes for what is wrong here first, then ours, then Roslyn's refactorings.
    public async Task<IReadOnlyList<ActionInfo>> GetActions(ActionsRequest request)
    {
        var document = workspace.TryGetDocument(request.Path);
        if (document == null)
            return request.Length > 0 ? [] : await RazorActionsAsync(request.Path, request.Offset);

        var roslyn = await roslynActions.ListAsync(document, new TextSpan(request.Offset, request.Length), CancellationToken.None);
        var own = request.Length > 0 ? [] : await OwnActionsAsync(document, request.Path, request.Offset);
        return [.. roslyn.Fixes, .. own, .. roslyn.Refactorings];
    }

    async Task<IReadOnlyList<ActionInfo>> RazorActionsAsync(string path, int offset)
    {
        if (!path.EndsWith(".razor", StringComparison.OrdinalIgnoreCase))
            return [];
        return MoveCodeBehind.Target(path, await workspace.GetTextAsync(path), offset) is { } target
            ? [new ActionInfo("move-code-behind", $"Move to {Path.GetFileName(target)}")]
            : [];
    }

    async Task<IReadOnlyList<ActionInfo>> OwnActionsAsync(Document document, string path, int offset)
    {
        if (await locator.SymbolAtAsync(path, offset) is not var (found, symbol, _))
        {
            // Nothing bound here: maybe a dependency that is used before it exists.
            var target = await DependencyTarget.FindAsync(document, offset, CancellationToken.None);
            return target == null ? [] : [new ActionInfo("create-dependency", $"Create dependency {target.SuggestedInterface}...")];
        }

        var list = actions.Where(a => a.AppliesTo(symbol)).Select(a => new ActionInfo(a.Id, a.Title)).ToList();
        if (MoveToFile.Target(found, symbol) is { } newFile)
            list.Insert(0, new ActionInfo("move-to-file", $"Move to {Path.GetFileName(newFile)}"));
        if (symbol is INamedTypeSymbol type && await Integration.IsUnusedAsync(found.Project.Solution, type, CancellationToken.None))
            list.Insert(0, new ActionInfo("propose-integration", "Propose integration..."));
        return list;
    }

    public async Task<ChangeProposal> ProposeCodeAction(CodeActionRequest request)
    {
        try
        {
            return await roslynActions.ProposeAsync(request.Id, request.Keep, CancellationToken.None);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            return Proposals.Refused(e.Message);
        }
    }

    public async Task<ActionResult> RunAction(RunActionRequest request)
    {
        var action = actions.FirstOrDefault(a => a.Id == request.ActionId);
        var found = await locator.SymbolAtAsync(request.Path, request.Offset);

        if (action == null || found is not var (document, symbol, _) || !action.AppliesTo(symbol))
            return new ActionResult(false, "Action does not apply here", []);

        try
        {
            return await action.RunAsync(document, symbol, requests.Next());
        }
        catch (OperationCanceledException)
        {
            return new ActionResult(false, "Cancelled", []);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            return new ActionResult(false, $"{action.Title} failed: {e.Message}", []);
        }
    }

    public void CancelUserRequest(object? request = null) => requests.Cancel();

    public async Task<HoverResult> GetHover(PositionRequest request)
    {
        if (RazorSource.IsRazor(request.Path))
        {
            return await razor.SolutionAsync(CancellationToken.None) is { } solution
                && await RazorSource.SymbolAtAsync(solution, request.Path, request.Offset, CancellationToken.None) is { } found
                ? new HoverResult(await Hover.MarkdownAsync(found.Document, found.Symbol, found.Position, CancellationToken.None), found.Span.Start, found.Span.Length)
                : new HoverResult(null, 0, 0);
        }

        if (await locator.SymbolAtAsync(request.Path, request.Offset) is not var (document, symbol, span))
            return new HoverResult(null, 0, 0);

        return new HoverResult(await Hover.MarkdownAsync(document, symbol, request.Offset, CancellationToken.None), span.Start, span.Length);
    }

    public async Task<SignatureHelpResult?> GetSignatureHelp(PositionRequest request)
    {
        if (RazorSource.IsRazor(request.Path))
        {
            if (await razor.SolutionAsync(CancellationToken.None) is not { } solution
                || await RazorSource.PositionAsync(solution, request.Path, request.Offset, CancellationToken.None) is not var (generated, position))
                return null;
            var isWritten = await RazorSource.IsWrittenAsync(solution, request.Path, CancellationToken.None);
            return await SignatureHelp.AtAsync(generated, position, isWritten, CancellationToken.None);
        }

        var document = workspace.TryGetDocument(request.Path);
        return document == null ? null : await SignatureHelp.AtAsync(document, request.Offset, CancellationToken.None);
    }

    public async Task<TriggerResult> ExpandTrigger(TriggerRequest request)
    {
        var document = workspace.TryGetDocument(request.Path);
        var trigger = triggers.FirstOrDefault(t => t.Id == request.Trigger);
        return document == null || trigger == null
            ? new TriggerResult([], -1)
            : await trigger.ExpandAsync(document, request.Offset, CancellationToken.None);
    }

    public async Task<ClassificationResult> GetClassifications(DocumentRequest request)
    {
        if (RazorSource.IsRazor(request.Path))
            return await razor.MappingAsync(request.Path, CancellationToken.None) is { } mapping ? await Classification.ForRazorAsync(mapping, CancellationToken.None) : new ClassificationResult([], [], []);

        var document = workspace.TryGetDocument(request.Path);
        return document == null ? new ClassificationResult([], [], []) : await Classification.ForDocumentAsync(document, CancellationToken.None);
    }

    static string DescribeKind(ISymbol symbol) => symbol switch
    {
        INamedTypeSymbol type => type.TypeKind.ToString(),
        IMethodSymbol method => method.MethodKind == MethodKind.Ordinary ? "Method" : method.MethodKind.ToString(),
        _ => symbol.Kind.ToString(),
    };
}
