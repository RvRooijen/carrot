using Ide.Server.Actions;
using Ide.Server.Claude;
using Ide.Server.Common;
using Ide.Server.Completion;
using Ide.Server.Generate;
using Ide.Server.Implementation;
using Ide.Server.Navigation;
using Ide.Server.Refactoring;
using Ide.Server.Rpc;
using Ide.Server.Rpc.Endpoints;
using Ide.Server.RunProfiles;
using Ide.Server.Triggers;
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
        services.AddSingleton<CreateDependency>();
        services.AddSingleton<SafeDelete>();
        services.AddSingleton<Rename>();

        // The Alt+Enter menu: every registered action, filtered per symbol.
        services.AddSingleton<ISymbolAction, ImplementFromSignatureAction>();
        services.AddSingleton<ISymbolAction>(new PlaceholderAction("generate-tests", "Generate unit tests",
            s => s is IMethodSymbol { MethodKind: MethodKind.Ordinary } or INamedTypeSymbol { TypeKind: TypeKind.Class }));
        services.AddSingleton<ISymbolAction>(new PlaceholderAction("implement-interface", "Create implementation",
            s => s is INamedTypeSymbol { TypeKind: TypeKind.Interface }));
        services.AddSingleton<ISymbolAction>(new PlaceholderAction("extract-interface", "Extract interface",
            s => s is INamedTypeSymbol { TypeKind: TypeKind.Class }));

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
        services.AddSingleton<RpcServer>();

        return services;
    }
}
