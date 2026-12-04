using Ide.Server.Common;
using Ide.Server.Refactoring;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis.Text;

namespace Ide.Server.Rpc.Endpoints;

public sealed class RefactoringEndpoints(WorkspaceState workspace, CreateDependency createDependency, UserRequests requests) : IRpcEndpoint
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

    public async Task<DependencyProposal> ProposeDependency(CreateDependencyRequest request)
    {
        try
        {
            return await createDependency.ProposeAsync(request, requests.Next());
        }
        catch (OperationCanceledException)
        {
            return new DependencyProposal(false, "Cancelled", 0, [], []);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            return new DependencyProposal(false, e.Message, 0, [], []);
        }
    }

    public async Task<MultiFileResult> ApplyDependency(ApplyProposalRequest request)
    {
        try
        {
            return await createDependency.ApplyAsync(request);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            return new MultiFileResult(false, e.Message, [], [], [], null);
        }
    }

    public void DiscardDependency(object? request = null) => createDependency.Discard();
}
