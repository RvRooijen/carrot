using System.Text.Json;
using StreamJsonRpc;

namespace Ide.Server;

static class Host
{
    public static async Task RunAsync()
    {
        var stdout = Console.OpenStandardOutput();
        var stdin = Console.OpenStandardInput();

        // stdout is the RPC channel, anything else written to Console goes to stderr.
        Console.SetOut(Console.Error);

        var formatter = new SystemTextJsonFormatter();
        formatter.JsonSerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;

        using var rpc = new JsonRpc(new HeaderDelimitedMessageHandler(stdout, stdin, formatter));
        rpc.AddLocalRpcTarget(new IdeService(), new JsonRpcTargetOptions { MethodNameTransform = CommonMethodNameTransforms.CamelCase });
        rpc.StartListening();

        Console.Error.WriteLine("Ide.Server ready");
        await rpc.Completion;
    }
}
