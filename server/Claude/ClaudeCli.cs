using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace Ide.Server.Claude;

public sealed record ClaudeCall(string SystemPrompt, string Prompt, string WorkingDirectory)
{
    // Tools it may use without asking, so only read-only ones belong here. None when empty.
    public IReadOnlyList<string> Tools { get; init; } = [];
    public TimeSpan? TimeLimit { get; init; }
    // Keep the session so a later call can resume it with what it already read.
    public bool KeepSession { get; init; }
    public string? Resume { get; init; }
}

public sealed record ClaudeReply(string Text, string? SessionId);

// Runs `claude -p`: one prompt in, one reply out.
public sealed class ClaudeCli(ClaudeOptions options)
{
    public async Task<string> RunAsync(string systemPrompt, string prompt, string workingDirectory, CancellationToken cancellationToken) =>
        (await CallAsync(new ClaudeCall(systemPrompt, prompt, workingDirectory), cancellationToken)).Text;

    public async Task<ClaudeReply> CallAsync(ClaudeCall call, CancellationToken cancellationToken)
    {
        var systemPromptFile = Path.GetTempFileName();
        await File.WriteAllTextAsync(systemPromptFile, call.SystemPrompt, cancellationToken);

        try
        {
            var start = new ProcessStartInfo(options.Executable)
            {
                WorkingDirectory = call.WorkingDirectory,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                // Windows would otherwise decode with the console's code page and garble anything outside ASCII.
                StandardInputEncoding = new UTF8Encoding(false),
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
            };

            // The prompt goes over stdin: a command line on Windows holds at most 32,767 characters.
            var args = new List<string>
            {
                "-p",
                "--system-prompt-file", systemPromptFile,
                "--output-format", "json",
                "--model", options.Model,
                "--effort", options.Effort,
                "--disable-slash-commands",
                "--strict-mcp-config",
            };
            if (!call.KeepSession && call.Resume == null)
                args.Add("--no-session-persistence");
            if (call.Resume != null)
                args.AddRange(["--resume", call.Resume]);

            // Variadic options last, so nothing after them is read as a tool name.
            args.Add("--tools");
            if (call.Tools.Count > 0)
            {
                args.AddRange(call.Tools);
                args.Add("--allowedTools");
                args.AddRange(call.Tools);
            }
            else
            {
                args.Add("");
            }

            foreach (var arg in args)
                start.ArgumentList.Add(arg);

            using var process = Process.Start(start) ?? throw new InvalidOperationException("Could not start claude");
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            timeout.CancelAfter(call.TimeLimit ?? options.Timeout);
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

            await process.StandardInput.WriteAsync(call.Prompt);
            process.StandardInput.Close();

            var stdout = process.StandardOutput.ReadToEndAsync(timeout.Token);
            var stderr = process.StandardError.ReadToEndAsync(timeout.Token);
            await process.WaitForExitAsync(timeout.Token);

            var output = await stdout;
            if (process.ExitCode != 0 && output.Length == 0)
                throw new InvalidOperationException($"claude exited with {process.ExitCode}: {(await stderr).Trim()}");

            using var json = JsonDocument.Parse(output);
            var root = json.RootElement;
            var result = root.GetProperty("result").GetString() ?? "";
            if (root.TryGetProperty("is_error", out var isError) && isError.GetBoolean())
                throw new InvalidOperationException($"claude: {result}");

            var sessionId = root.TryGetProperty("session_id", out var session) ? session.GetString() : null;
            return new ClaudeReply(result, sessionId);
        }
        finally
        {
            File.Delete(systemPromptFile);
        }
    }
}
