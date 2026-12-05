using System.Runtime.Loader;
using Ide.Probe;

// Loaded by the runtime before Main through DOTNET_STARTUP_HOOKS, when the IDE runs the program with views
// open. It connects to the IDE and starts listening; the methods the views trace call into Hooks themselves,
// because the IDE rewrote them in its copy of the build.
internal class StartupHook
{
    public static void Initialize()
    {
        try
        {
            // The rewritten assemblies reference Ide.Probe, which is in no deps.json: this is the one they get.
            var self = typeof(Hooks).Assembly;
            AssemblyLoadContext.Default.Resolving += (_, name) => name.Name == self.GetName().Name ? self : null;

            Hooks.Start(Config.FromEnvironment(), Channel.Connect());
        }
        catch (Exception e)
        {
            // The program runs as it would without the IDE; only the views stay empty.
            Console.Error.WriteLine($"[ide] probe not started: {e.Message}");
        }
    }
}
