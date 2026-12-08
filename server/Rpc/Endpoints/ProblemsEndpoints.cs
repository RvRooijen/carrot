using Ide.Server.Common;
using Ide.Server.Problems;
using Ide.Server.Workspace;

namespace Ide.Server.Rpc.Endpoints;

public sealed class ProblemsEndpoints(WorkspaceState workspace, RazorSource razor) : IRpcEndpoint
{
    // The app asks again after every edit; an older pass is no longer worth finishing.
    readonly LatestOnly solutionPasses = new();

    public async Task<IReadOnlyList<DiagnosticInfo>> GetDiagnostics(DocumentRequest request)
    {
        if (RazorSource.IsRazor(request.Path))
            return await razor.MappingAsync(request.Path, CancellationToken.None) is { } mapping ? await ProblemFinder.ForRazorAsync(mapping, request.Path, CancellationToken.None) : [];

        var document = workspace.TryGetDocument(request.Path);
        return document == null ? [] : await ProblemFinder.ForDocumentAsync(document, CancellationToken.None);
    }

    // Null when a newer request replaced this one.
    public async Task<IReadOnlyList<DiagnosticInfo>?> GetSolutionDiagnostics(object? request = null)
    {
        var cancellationToken = solutionPasses.Next();
        try
        {
            // With the Razor files as they are in the editor.
            return await razor.SolutionAsync(cancellationToken) is { } solution ? await ProblemFinder.ForSolutionAsync(solution, cancellationToken) : [];
        }
        catch (OperationCanceledException)
        {
            return null;
        }
    }
}
