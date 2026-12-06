using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using Ide.Server.Claude;
using Ide.Server.Rpc;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis;

namespace Ide.Server.Views;

public sealed record ViewResult(bool Success, string? Message, ViewInfo? View);

// Create view: Claude reads a class and what it touches, and writes a view of it once: a page that shows what
// this class does at runtime, in a form that fits it. It gets the API the IDE gives views and nothing else; it
// changes no code. Update view: the same, for a view whose class changed since.
public sealed partial class ViewMaker(ClaudeCli claude, WorkspaceState workspace, ViewStore store, ClientNotifications notifications)
{
    public static readonly string Api = ReadApi();

    static string ReadApi()
    {
        using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("view-api.d.ts")!;
        return new StreamReader(stream).ReadToEnd();
    }

    static readonly string SystemPrompt = $$"""
        You make views for a C# IDE. The IDE shows the running solution as one big canvas: projects and classes are blocks. A class view is a small HTML page rendered inside its class's block, in a sandboxed iframe. It is made once and then reacts live to every run of the program. It is for debugging and understanding what this class really does at runtime; it never changes code.

        Read the class and what it touches with Read, Grep and Glob before you write anything. Then design the view for this class: what would the developer want to see of it while it runs, and why? Show it in a form that fits the class (a timeline per call, a row per item it processes, a state machine, a queue, ...), not a generic log table. Make silent failures visible: swallowed exceptions, retries, empty results, values that get cut off.

        The view gets exactly this API, as the global `ide`, and nothing else from the IDE:

        ```ts
        {{Api}}
        ```

        Rules:
        - Subscribe first (trace, logs, exceptions, http, run, output), then call ide.ready() once.
        - trace() targets must be ordinary methods of classes in this solution: not constructors, property accessors, generic methods or methods of generic types. Use the full type name with its namespace.
        - Use `within` filters to tie logs, exceptions and HTTP to this class's calls; `parentId` ties events to the traced call they happened in.
        - Keep snapshots small: `args` with only the names you show, `result: "count"` or `"none"` where the value does not matter, `maxString`, `maxItems`, and `perSecond` for methods that run very often.
        - Handle both sizes of the block: `ide.block.zoom` is "overview" when the block is small on the canvas (a glanceable summary: a few numbers, a sparkline, the state) and "detail" when the developer zooms in (the full view). Re-render on `ide.block.onResize`.
        - A run starts over: on ide.run phase "start", clear what was shown of the previous run.
        - Make items clickable where they belong to code: ide.reveal({ type, member, find }).
        - Self-contained: no external scripts, fonts, images or requests. Plain JS in a <script>, CSS in a <style>.
        - Dark theme that fits a code editor: background #1e1e1e, text #d4d4d4, muted #858585, accent #4fc1ff, errors #f48771, warnings #cca700, success #89d185; font 12px system-ui, monospace for values.
        - Keep it fast: bounded buffers (keep the last few hundred calls), render with requestAnimationFrame, never block on large values.

        Reply with one complete HTML file in a ```html code block, and nothing after it.
        """;

    CancellationTokenSource? running;

    public void Cancel() => running?.Cancel();

    public async Task<ViewResult> CreateAsync(INamedTypeSymbol type)
    {
        var name = Symbols.Metadata(type);
        var file = type.Locations.FirstOrDefault(l => l.IsInSource)?.SourceTree?.FilePath;
        var prompt = new StringBuilder();
        prompt.AppendLine($"Make the view of the class `{name}`{(file != null ? $" ({Relative(file)})" : "")}.");
        AppendProjects(prompt);
        return await RunAsync(name, $"Making a view of {type.Name}", prompt.ToString());
    }

    public async Task<ViewResult> UpdateAsync(string type, CancellationToken cancellationToken = default)
    {
        if (!store.Exists(type))
            return new ViewResult(false, $"There is no view of {type}", null);
        var current = await store.DescribeAsync(type, cancellationToken);
        var prompt = new StringBuilder();
        prompt.AppendLine($"The class `{type}` changed since its view was made. Read it again and update the view so what it traces and filters on matches the code. Keep what still works, and keep its look.");
        if (current.Missing.Count > 0)
        {
            prompt.AppendLine();
            prompt.AppendLine("These are no longer in the code:");
            foreach (var missing in current.Missing)
                prompt.AppendLine($"- {missing}");
        }
        AppendProjects(prompt);
        prompt.AppendLine();
        prompt.AppendLine("The view as it is:");
        prompt.AppendLine("```html");
        prompt.AppendLine(current.Html);
        prompt.AppendLine("```");
        return await RunAsync(type, $"Updating the view of {current.Name}", prompt.ToString());
    }

    async Task<ViewResult> RunAsync(string type, string label, string prompt)
    {
        if (workspace.Folder is not { } folder)
            return new ViewResult(false, "No solution open", null);

        running?.Cancel();
        using var cancel = new CancellationTokenSource();
        running = cancel;
        notifications.Progress("view", label);
        try
        {
            var call = new ClaudeCall(SystemPrompt, prompt, folder)
            {
                Tools = ["Read", "Grep", "Glob"],
                TimeLimit = TimeSpan.FromMinutes(10),
                KeepSession = true,
                OnActivity = text => notifications.Progress("view", text),
            };
            var reply = await claude.CallAsync(call, cancel.Token);

            // A reply that describes the view instead of being it gets one more turn to write it.
            if (Html(reply.Text) == null && reply.SessionId != null)
            {
                Console.Error.WriteLine($"View of {type} without html, asking again. The reply was:\n{reply.Text}");
                reply = await claude.CallAsync(call with
                {
                    Prompt = "Now write the view: reply with the one complete HTML file in a ```html code block, and nothing else.",
                    Resume = reply.SessionId,
                }, cancel.Token);
            }

            if (Html(reply.Text) is not { } html)
                return new ViewResult(false, $"Claude wrote no view: {Shorten(reply.Text)}", null);
            await store.WriteHtmlAsync(type, html, cancel.Token);
            return new ViewResult(true, null, await store.DescribeAsync(type, cancel.Token));
        }
        catch (OperationCanceledException)
        {
            return new ViewResult(false, "Cancelled", null);
        }
        finally
        {
            notifications.Done("view");
            if (running == cancel)
                running = null;
        }
    }

    void AppendProjects(StringBuilder prompt)
    {
        if (workspace.Solution is not { } solution)
            return;
        prompt.AppendLine();
        prompt.AppendLine("Projects:");
        foreach (var project in solution.Projects.Where(p => p.FilePath != null))
            prompt.AppendLine($"- {project.Name}: {Relative(project.FilePath!)}");
    }

    string Relative(string path) => workspace.Folder is { } folder ? Path.GetRelativePath(folder, path).Replace('\\', '/') : path;

    // The largest html block: a reply that shows a snippet before the file still gives the file.
    public static string? Html(string reply)
    {
        var html = HtmlBlock().Matches(reply).Select(m => m.Groups[1].Value).MaxBy(b => b.Length);
        return html != null && html.Contains("ide.ready") ? html.Trim() + "\n" : null;
    }

    static string Shorten(string text)
    {
        var flat = string.Join(' ', text.Split(['\r', '\n'], StringSplitOptions.RemoveEmptyEntries)).Trim();
        return flat.Length <= 300 ? flat : flat[..300] + "...";
    }

    [GeneratedRegex(@"```html\s*\n(.*?)\n```", RegexOptions.Singleline)]
    private static partial Regex HtmlBlock();
}
