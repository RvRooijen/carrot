namespace Ide.Server.Claude;

public sealed record ClaudeOptions(string Executable, string Model, string Effort, TimeSpan Timeout)
{
    public static ClaudeOptions FromEnvironment() => new(
        Environment.GetEnvironmentVariable("CLAUDE_BIN") ?? "claude",
        Environment.GetEnvironmentVariable("IDE_MODEL") ?? "claude-sonnet-5-5",
        Environment.GetEnvironmentVariable("IDE_EFFORT") ?? "medium",
        TimeSpan.FromMinutes(2));
}
