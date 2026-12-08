using Ide.Server.Workspace;

namespace Ide.Server.Rpc.Endpoints;

public sealed class WorkspaceEndpoints(WorkspaceState workspace) : IRpcEndpoint
{
    public Task<WorkspaceInfo> OpenWorkspace(OpenWorkspaceRequest request) => workspace.OpenAsync(request.Path);

    public Task<string> GetDocumentText(DocumentRequest request) => workspace.GetTextAsync(request.Path);

    public void UpdateDocument(UpdateDocumentRequest request) => workspace.SetText(request.Path, request.Text);

    public Task SaveDocument(DocumentRequest request) => workspace.SaveAsync(request.Path);

    public async Task<RenameFileResult> RenameFile(RenameFileRequest request)
    {
        var newPath = await workspace.RenameAsync(request.Path, request.NewName);
        return new RenameFileResult(newPath, workspace.Describe());
    }

    public async Task<WorkspaceInfo> CreateFile(CreateFileRequest request)
    {
        await workspace.CreateAsync(request.Path, request.Text);
        return workspace.Describe();
    }

    public async Task<RereadResult> RereadDocuments(RereadRequest request) =>
        await workspace.RereadAsync(request.Paths) ? new RereadResult(false, workspace.Describe()) : new RereadResult(true, null);

    public WorkspaceInfo DeleteFile(DocumentRequest request)
    {
        workspace.Delete(request.Path);
        return workspace.Describe();
    }
}
