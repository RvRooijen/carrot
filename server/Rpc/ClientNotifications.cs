using StreamJsonRpc;

namespace Ide.Server.Rpc;

// Messages from the server to the app that are not answers to a request: for now, progress of slow work.
public sealed class ClientNotifications
{
    JsonRpc? rpc;

    public void Attach(JsonRpc connection) => rpc = connection;

    public void Progress(string id, string label, double? fraction = null) =>
        Send(new ProgressNotification(id, label, fraction, false));

    public void Done(string id) => Send(new ProgressNotification(id, "", null, true));

    void Send(ProgressNotification notification)
    {
        // Fire and forget: progress that does not arrive is no reason to stop the work.
        _ = rpc?.NotifyWithParameterObjectAsync("progress", notification);
    }
}
