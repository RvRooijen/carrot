namespace Ide.Server.Common;

// For requests where only the newest one matters (search, previews): starting one cancels the one before it.
public sealed class LatestOnly
{
    CancellationTokenSource? current;

    public CancellationToken Next()
    {
        var next = new CancellationTokenSource();
        Interlocked.Exchange(ref current, next)?.Cancel();
        return next.Token;
    }

    public void Cancel() => current?.Cancel();
}
