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

    public async Task<MultiFileResult> CreateDependency(CreateDependencyRequest request)
    {
        try
        {
            return await createDependency.RunAsync(request, requests.Next());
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
}
