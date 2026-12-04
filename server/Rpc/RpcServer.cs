using System.Text.Json;
using StreamJsonRpc;

namespace Ide.Server.Rpc;

// Marks a class whose public methods are callable from the app.
public interface IRpcEndpoint;

public sealed class RpcServer(IEnumerable<IRpcEndpoint> endpoints, ClientNotifications notifications)
{
    public async Task RunAsync()
    {
        var stdout = Console.OpenStandardOutput();
        var stdin = Console.OpenStandardInput();

        // stdout is the RPC channel, anything else written to Console goes to stderr.
        Console.SetOut(Console.Error);

        var formatter = new SystemTextJsonFormatter();
        formatter.JsonSerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;

        using var rpc = new JsonRpc(new HeaderDelimitedMessageHandler(stdout, stdin, formatter));
        var options = new JsonRpcTargetOptions { MethodNameTransform = CommonMethodNameTransforms.CamelCase };
        // With the concrete type: the generic overload would only expose IRpcEndpoint's (empty) surface.
        foreach (var endpoint in endpoints)
            rpc.AddLocalRpcTarget(endpoint.GetType(), endpoint, options);

        notifications.Attach(rpc);
        rpc.StartListening();
        Console.Error.WriteLine("Ide.Server ready");
        await rpc.Completion;
    }
}
