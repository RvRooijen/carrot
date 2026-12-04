using System.Diagnostics;
using System.Text.Json;

namespace Ide.Server.Claude;

// Runs `claude -p` without tools: one prompt in, one reply out.
public static class ClaudeCli
{
    static readonly TimeSpan Timeout = TimeSpan.FromMinutes(2);

    public static async Task<string> RunAsync(string systemPrompt, string prompt, string workingDirectory, CancellationToken cancellationToken)
    {
        var systemPromptFile = Path.GetTempFileName();
        await File.WriteAllTextAsync(systemPromptFile, systemPrompt, cancellationToken);

        try
        {
            var start = new ProcessStartInfo(Environment.GetEnvironmentVariable("CLAUDE_BIN") ?? "claude")
            {
                WorkingDirectory = workingDirectory,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
            };

            // The prompt goes over stdin: a command line on Windows holds at most 32,767 characters.
            string[] args =
            [
                "-p",
                "--system-prompt-file", systemPromptFile,
                "--tools", "",
                "--output-format", "json",
                "--model", Environment.GetEnvironmentVariable("IDE_MODEL") ?? "claude-opus-5-5",
                "--effort", Environment.GetEnvironmentVariable("IDE_EFFORT") ?? "medium",
                "--no-session-persistence",
                "--disable-slash-commands",
                "--strict-mcp-config",
            ];
            foreach (var arg in args)
                start.ArgumentList.Add(arg);

            using var process = Process.Start(start) ?? throw new InvalidOperationException("Could not start claude");
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            timeout.CancelAfter(Timeout);
            using var kill = timeout.Token.Register(() =>
            {
                try
                {
                    process.Kill(entireProcessTree: true);
                }
                catch (InvalidOperationException)
                {
                    // Already exited.
                }
            });

            await process.StandardInput.WriteAsync(prompt);
            process.StandardInput.Close();

            var stdout = process.StandardOutput.ReadToEndAsync(timeout.Token);
            var stderr = process.StandardError.ReadToEndAsync(timeout.Token);
            await process.WaitForExitAsync(timeout.Token);

            var output = await stdout;
            if (process.ExitCode != 0 && output.Length == 0)
                throw new InvalidOperationException($"claude exited with {process.ExitCode}: {(await stderr).Trim()}");

            using var json = JsonDocument.Parse(output);
            var result = json.RootElement.GetProperty("result").GetString() ?? "";
            if (json.RootElement.TryGetProperty("is_error", out var isError) && isError.GetBoolean())
                throw new InvalidOperationException($"claude: {result}");

            return result;
        }
        finally
        {
            File.Delete(systemPromptFile);
        }
    }
}
