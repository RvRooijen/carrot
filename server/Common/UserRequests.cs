namespace Ide.Server.Common;

// The action the person asked for and is waiting on (Implement, Generate, Create dependency, ...).
// One at a time; Esc in the app cancels it, which also stops a Claude call that is running for it.
public sealed class UserRequests
{
    readonly LatestOnly current = new();

    public CancellationToken Next() => current.Next();

    public void Cancel() => current.Cancel();
}
