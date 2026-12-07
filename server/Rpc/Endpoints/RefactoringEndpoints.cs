using Ide.Server.Common;
using Ide.Server.Refactoring;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis.Text;

namespace Ide.Server.Rpc.Endpoints;

public sealed class RefactoringEndpoints(
    WorkspaceState workspace,
    SymbolLocator locator,
    CreateDependency createDependency,
    SafeDelete safeDelete,
    Rename rename,
    MoveToFile moveToFile,
    MoveCodeBehind moveCodeBehind,
    Integration integration,
    Proposals proposals,
    UserRequests requests) : IRpcEndpoint
{
    public async Task<ExtractMethodAnalysis> AnalyzeExtractMethod(SelectionRequest request)
    {
        var document = workspace.TryGetDocument(request.Path);
        if (document == null)
            return new ExtractMethodAnalysis(false, "Only C# files", null, [], false, false);

        return await Refactoring.ExtractMethod.AnalyzeAsync(document, new TextSpan(request.Start, request.Length), CancellationToken.None);
    }

    public async Task<ExtractMethodResult> ExtractMethod(ExtractMethodRequest request)
    {
        var document = workspace.TryGetDocument(request.Path);
        if (document == null)
            return new ExtractMethodResult(false, "Only C# files", null, []);

        try
        {
            return await Refactoring.ExtractMethod.RunAsync(document, request, CancellationToken.None);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            return new ExtractMethodResult(false, e.Message, null, []);
        }
    }

    public async Task<ChangeProposal> ProposeDependency(CreateDependencyRequest request)
    {
        try
        {
            return await createDependency.ProposeAsync(request, requests.Next());
        }
        catch (OperationCanceledException)
        {
            return Proposals.Refused("Cancelled");
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            return Proposals.Refused(e.Message);
        }
    }

    public async Task<ChangeProposal> ProposeSafeDelete(SafeDeleteRequest request)
    {
        if (workspace.Solution is not { } solution || await locator.SymbolAtAsync(request.Path, request.Offset) is not var (document, symbol, _))
            return Proposals.Refused("No symbol at the cursor");
        try
        {
            return await safeDelete.ProposeAsync(solution, document, symbol, request, requests.Next());
        }
        catch (OperationCanceledException)
        {
            return Proposals.Refused("Cancelled");
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            return Proposals.Refused(e.Message);
        }
    }

    public async Task<ChangeProposal> ProposeRename(RenameRequest request)
    {
        if (workspace.Solution is not { } solution || await locator.SymbolAtAsync(request.Path, request.Offset) is not var (document, symbol, _))
            return Proposals.Refused("No symbol at the cursor");
        try
        {
            return await rename.ProposeAsync(solution, document, symbol, request.NewName, requests.Next());
        }
        catch (OperationCanceledException)
        {
            return Proposals.Refused("Cancelled");
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            return Proposals.Refused(e.Message);
        }
    }

    public async Task<ChangeProposal> ProposeMoveToFile(PositionRequest request)
    {
        if (await locator.SymbolAtAsync(request.Path, request.Offset) is not var (document, symbol, _))
            return Proposals.Refused("No type at the cursor");
        return await moveToFile.ProposeAsync(document, symbol, CancellationToken.None);
    }

    public async Task<MultiFileResult> MoveCodeBehind(PositionRequest request)
    {
        try
        {
            return await moveCodeBehind.RunAsync(request.Path, request.Offset, requests.Next());
        }
        catch (OperationCanceledException)
        {
            return new MultiFileResult(false, "Cancelled", [], [], [], null);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            return new MultiFileResult(false, e.Message, [], [], [], null);
        }
    }

    public async Task<ChangeProposal> ProposeIntegration(PositionRequest request)
    {
        if (await locator.SymbolAtAsync(request.Path, request.Offset) is not var (document, symbol, _) || symbol is not Microsoft.CodeAnalysis.INamedTypeSymbol type)
            return Proposals.Refused("No type at the cursor");
        try
        {
            return await integration.ProposeAsync(document, type);
        }
        catch (OperationCanceledException)
        {
            return Proposals.Refused("Cancelled");
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            return Proposals.Refused(e.Message);
        }
    }

    public void CancelIntegration(object? request = null) => integration.Cancel();

    // Applying or dropping whatever proposal was shown last (Create dependency, Safe delete, ...).
    public async Task<MultiFileResult> ApplyProposal(ApplyProposalRequest request)
    {
        try
        {
            return await proposals.ApplyAsync(request);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            return new MultiFileResult(false, e.Message, [], [], [], null);
        }
    }

    public void DiscardProposal(object? request = null) => proposals.Discard();
}
