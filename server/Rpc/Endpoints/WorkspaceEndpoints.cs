using Ide.Server.Workspace;

namespace Ide.Server.Rpc.Endpoints;

public sealed class WorkspaceEndpoints(WorkspaceState workspace) : IRpcEndpoint
{
    public Task<WorkspaceInfo> OpenWorkspace(OpenWorkspaceRequest request) => workspace.OpenAsync(request.Path);

    public Task<string> GetDocumentText(DocumentRequest request) => workspace.GetTextAsync(request.Path);

    public void UpdateDocument(UpdateDocumentRequest request) => workspace.SetText(request.Path, request.Text);

    public Task SaveDocument(DocumentRequest request) => workspace.SaveAsync(request.Path);
}
