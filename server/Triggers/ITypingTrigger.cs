using Ide.Server.Rpc;
using Microsoft.CodeAnalysis;

namespace Ide.Server.Triggers;

// Something typed that the editor expands, worked out from the code around it. The app recognizes the typing
// (the id); the server decides whether it applies here and what it becomes.
public interface ITypingTrigger
{
    string Id { get; }
    Task<TriggerResult> ExpandAsync(Document document, int offset, CancellationToken cancellationToken);
}
