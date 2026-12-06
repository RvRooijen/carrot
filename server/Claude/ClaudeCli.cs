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
    // What it is doing right now (reading a file, searching, a line of its thinking), while it works.
    public Action<string>? OnActivity { get; init; }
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
            // The person's own CLAUDE.md (language, "discuss before you write code", ...) is not for these calls: they
            // expect an answer in a fixed form.
            start.Environment["CLAUDE_CODE_DISABLE_CLAUDE_MDS"] = "1";

            // The prompt goes over stdin: a command line on Windows holds at most 32,767 characters.
            var args = new List<string>
            {
                "-p",
                "--system-prompt-file", systemPromptFile,
                "--output-format", call.OnActivity == null ? "json" : "stream-json",
                "--model", options.Model,
                "--effort", options.Effort,
                "--disable-slash-commands",
                "--strict-mcp-config",
            };
            if (call.OnActivity != null)
                args.Add("--verbose");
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

            var stderr = process.StandardError.ReadToEndAsync(timeout.Token);
            if (call.OnActivity != null)
            {
                var streamed = await ReadStreamAsync(process.StandardOutput, call.OnActivity, timeout.Token);
                await process.WaitForExitAsync(timeout.Token);
                if (streamed == null)
                    throw new InvalidOperationException($"claude exited with {process.ExitCode}: {(await stderr).Trim()}");
                return streamed;
            }

            var stdout = process.StandardOutput.ReadToEndAsync(timeout.Token);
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

    // stream-json: one event per line. The reply is all text after the last tool call; a long reply comes in
    // several messages (it continues where the output limit cut it off), and `result` holds only the last one.
    static async Task<ClaudeReply?> ReadStreamAsync(StreamReader output, Action<string> onActivity, CancellationToken cancellationToken)
    {
        var reply = new StringBuilder();
        string? sessionId = null;
        while (await output.ReadLineAsync(cancellationToken) is { } line)
        {
            if (line.Length == 0 || line[0] != '{')
                continue;
            using var json = JsonDocument.Parse(line);
            var root = json.RootElement;
            var type = root.TryGetProperty("type", out var t) ? t.GetString() : null;
            if (root.TryGetProperty("session_id", out var session))
                sessionId = session.GetString();

            if (type == "result")
            {
                var result = root.TryGetProperty("result", out var r) ? r.GetString() ?? "" : "";
                if (root.TryGetProperty("is_error", out var isError) && isError.GetBoolean())
                    throw new InvalidOperationException($"claude: {result}");
                return new ClaudeReply(reply.Length > 0 ? reply.ToString() : result, sessionId);
            }
            if (type != "assistant" || !root.TryGetProperty("message", out var message) || !message.TryGetProperty("content", out var content))
                continue;

            foreach (var block in content.EnumerateArray())
            {
                switch (block.GetProperty("type").GetString())
                {
                    case "tool_use":
                        reply.Clear();
                        onActivity(DescribeTool(block));
                        break;
                    case "text":
                        var text = block.GetProperty("text").GetString() ?? "";
                        reply.Append(text);
                        onActivity(DescribeText(text));
                        break;
                    case "thinking" when block.TryGetProperty("thinking", out var thinking) && FirstLine(thinking.GetString()) is { } thought:
                        onActivity(thought);
                        break;
                }
            }
        }
        return null;
    }

    static string DescribeTool(JsonElement block)
    {
        var input = block.TryGetProperty("input", out var i) ? i : default;
        string? Get(string name) => input.ValueKind == JsonValueKind.Object && input.TryGetProperty(name, out var v) ? v.GetString() : null;
        return block.GetProperty("name").GetString() switch
        {
            "Read" => $"Reading {Path.GetFileName(Get("file_path"))}",
            "Grep" => $"Searching for {Get("pattern")}",
            "Glob" => $"Looking for {Get("pattern")}",
            var name => name ?? "",
        };
    }

    static string DescribeText(string text) =>
        text.TrimStart().StartsWith("###") || text.Contains("<<<<<<<") || text.Contains("```")
            ? "Writing the changes"
            : FirstLine(text) ?? "Writing the changes";

    static string? FirstLine(string? text)
    {
        var line = text?.Split('\n').Select(l => l.Trim()).FirstOrDefault(l => l.Length > 0);
        return line == null ? null : line.Length <= 120 ? line : line[..120] + "...";
    }
}
