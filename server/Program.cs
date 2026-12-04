using Ide.Server;
using Microsoft.Build.Locator;

// Must run before any MSBuild type gets loaded, so workspace code lives in Host.
MSBuildLocator.RegisterDefaults();
await Host.RunAsync();
