using Ide.Server.Common;
using Ide.Server.Problems;
using Ide.Server.Workspace;

namespace Ide.Server.Rpc.Endpoints;

public sealed class ProblemsEndpoints(WorkspaceState workspace) : IRpcEndpoint
{
    // The app asks again after every edit; an older pass is no longer worth finishing.
    readonly LatestOnly solutionPasses = new();

    public async Task<IReadOnlyList<DiagnosticInfo>> GetDiagnostics(DocumentRequest request)
    {
        var document = workspace.TryGetDocument(request.Path);
        return document == null ? [] : await ProblemFinder.ForDocumentAsync(document, CancellationToken.None);
    }

    // Null when a newer request replaced this one.
    public async Task<IReadOnlyList<DiagnosticInfo>?> GetSolutionDiagnostics(object? request = null)
    {
        var cancellationToken = solutionPasses.Next();
        if (workspace.Solution == null)
            return [];

        try
        {
            return await ProblemFinder.ForSolutionAsync(workspace.Solution, cancellationToken);
        }
        catch (OperationCanceledException)
        {
            return null;
        }
    }
}
