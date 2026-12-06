using Ide.Server.Actions;
using Ide.Server.Claude;
using Ide.Server.Common;
using Ide.Server.Completion;
using Ide.Server.Generate;
using Ide.Server.Implementation;
using Ide.Server.Navigation;
using Ide.Server.Probes;
using Ide.Server.Refactoring;
using Ide.Server.Rpc;
using Ide.Server.Rpc.Endpoints;
using Ide.Server.RunProfiles;
using Ide.Server.Triggers;
using Ide.Server.Views;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis;
using Microsoft.Extensions.DependencyInjection;

namespace Ide.Server;

static class App
{
    public static async Task RunAsync()
    {
        await using var services = ConfigureServices().BuildServiceProvider();
        await services.GetRequiredService<RpcServer>().RunAsync();
    }

    static IServiceCollection ConfigureServices()
    {
        var services = new ServiceCollection();

        services.AddSingleton(ClaudeOptions.FromEnvironment());
        services.AddSingleton<ClaudeCli>();

        services.AddSingleton<ClientNotifications>();
        services.AddSingleton<UserRequests>();
        services.AddSingleton<WorkspaceState>();
        services.AddSingleton<SymbolLocator>();
        services.AddSingleton<SourceLink>();
        services.AddSingleton<LibrarySource>();
        services.AddSingleton<Completions>();

        services.AddSingleton<MethodImplementer>();
        services.AddSingleton<MethodGenerator>();
        services.AddSingleton<RunProfileAdvisor>();
        services.AddSingleton<Proposals>();
        services.AddSingleton<RoslynActions>();
        services.AddSingleton<CreateDependency>();
        services.AddSingleton<SafeDelete>();
        services.AddSingleton<Rename>();
        services.AddSingleton<MoveToFile>();
        services.AddSingleton<Integration>();
        services.AddSingleton<ViewStore>();
        services.AddSingleton<ViewMaker>();
        services.AddSingleton<RunPreparer>();

        // The Alt+Enter menu: every registered action, filtered per symbol.
        services.AddSingleton<ISymbolAction, ImplementFromSignatureAction>();

        // Typing triggers, by the id the app sends when it sees one typed.
        services.AddSingleton<ITypingTrigger, DocumentationComment>();

        // Every endpoint class is an RPC target; its public methods are the protocol.
        services.AddSingleton<IRpcEndpoint, WorkspaceEndpoints>();
        services.AddSingleton<IRpcEndpoint, EditorEndpoints>();
        services.AddSingleton<IRpcEndpoint, GenerateEndpoints>();
        services.AddSingleton<IRpcEndpoint, SearchEndpoints>();
        services.AddSingleton<IRpcEndpoint, NavigationEndpoints>();
        services.AddSingleton<IRpcEndpoint, RefactoringEndpoints>();
        services.AddSingleton<IRpcEndpoint, CompletionEndpoints>();
        services.AddSingleton<IRpcEndpoint, ProblemsEndpoints>();
        services.AddSingleton<IRpcEndpoint, RunProfileEndpoints>();
        services.AddSingleton<IRpcEndpoint, ViewEndpoints>();
        services.AddSingleton<RpcServer>();

        return services;
    }
}
