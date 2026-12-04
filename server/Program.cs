using Ide.Server;
using Microsoft.Build.Locator;

// Must run before any MSBuild type gets loaded, so everything else starts from App.
MSBuildLocator.RegisterDefaults();
await App.RunAsync();
