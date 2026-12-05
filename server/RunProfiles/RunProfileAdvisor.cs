using System.Text.Json;
using System.Text.RegularExpressions;
using Ide.Server.Claude;
using Ide.Server.Rpc;

namespace Ide.Server.RunProfiles;

// Claude looks through the solution (read-only) in turns: first which choices there are for running the chosen
// projects, then, with the person's answers, the steps. After a try run it looks at why it did not come up and
// asks what it needs to know; the next configuration takes that along. Each turn resumes the one before, so it does not read again.
public sealed partial class RunProfileAdvisor(ClaudeCli claude)
{
    static readonly string[] ReadOnlyTools = ["Read", "Glob", "Grep"];
    static readonly TimeSpan TimeLimit = TimeSpan.FromMinutes(6);

    const string SystemPrompt = """
        You help configure how a .NET solution is run locally from an IDE. You can read the solution with Read, Glob and Grep; you cannot run anything. Paths are relative to the solution folder, with forward slashes.

        You are asked in turns.

        Turn 1, discovery. Find out what the chosen projects need to start: launchSettings.json (launch profiles, URLs), appsettings*.json (environments), docker-compose files and Dockerfiles, EF Core migrations and DbContexts, .env and .env.example files, READMEs and scripts that describe setup, and how the projects reach each other (URLs, ports, connection strings). Reply with exactly one ```json code block:

        {
          "summary": "One short sentence on what these projects need to run.",
          "options": [
            { "id": "environment", "label": "Environment", "kind": "choice", "choices": ["Development", "Production"], "value": "Development", "reason": "appsettings.Development.json" },
            { "id": "docker-db", "label": "Start docker service db (postgres)", "kind": "toggle", "value": true, "reason": "Api depends on it" },
            { "id": "env-file", "label": "Env file", "kind": "text", "value": ".env", "reason": "Program.cs loads it" }
          ]
        }

        Only offer options that follow from what you found in this solution; no generic ones. Every option is a real choice the developer makes; value is what you recommend. kind is toggle (value true or false), choice (value is one of choices) or text (value is a string). Think of: environment, launch profile per project, docker services the projects depend on (not the projects themselves), migrations per DbContext, where the env file is, ports or URLs that have to line up. Never put secrets in a value.

        Every project needs a ready line: what it prints once it is up, so the IDE knows it started. For ASP.NET Core that is "Now listening on"; for a worker or console app look at what it logs at startup (a log message in a hosted service, "Application started", ...). When you cannot tell from the code, add a text option with id "ready:<project name>", label "Ready line of <project name>", your best guess as value (or empty) and as reason why it is unclear.

        Keep it short: labels of a few words, reasons of at most ten words, only options that change how it runs. Leave out what has only one sensible value.

        Turn 2, configuration. You get the developer's answers (after a try run also to your questions, and what the run showed counts too). Reply with exactly one ```json code block:

        {
          "envFile": ".env",
          "env": { "KEY": "value" },
          "steps": [
            { "kind": "command", "name": "Database", "command": "docker compose up -d db", "cwd": "." },
            { "kind": "project", "name": "Api", "project": "Src/Api/Api.csproj", "launchProfile": "https", "environment": "Development", "env": { "KEY": "value" }, "args": [] }
          ],
          "notes": [ "What to put in the env file." ]
        }

        envFile and env are optional. Steps run in order. A command step runs in a shell from cwd and must finish on its own (docker compose up -d, not attached) before the next step; a project step is started with `dotnet run` and keeps running. Migrations use `dotnet ef database update` with --project and --startup-project. launchProfile must exist in that project's launchSettings.json; leave it out when there is none. Every project step has "ready": a regular expression (case-insensitive) for a line the project prints once it is up, from what you found or the developer's answer to its ready option. Never put secrets (passwords, keys, tokens, connection strings with credentials) in env: set envFile and list the keys in notes, saying where each value comes from.

        Notes are for what the developer has to do or know before running; at most four, one short sentence each. Nothing about what you left out or why.

        Turn 3, review of a try run. The IDE ran the steps once: it waited until every project printed its ready line, a step failed, a project quit, or three minutes passed, and then stopped everything. You get the steps as they were run, the state of each step and the output. Find out why it did not come up (or what in the output still goes wrong when it did), reading the solution where that helps. Reply with exactly one ```json code block:

        {
          "ok": false,
          "summary": "One short sentence on why it did not come up.",
          "issues": [ "Api: the connection to db was refused, the database step starts after it." ],
          "questions": [ { "id": "db-port", "label": "Port of the local database", "kind": "text", "value": "5432", "reason": "Not in appsettings or compose" } ]
        }

        ok is true when everything came up and the output shows nothing wrong; then leave out the rest but summary. issues: what went wrong, at most four, one short sentence each, starting with the step it is about, in words the developer understands without reading the output. questions: only what you need from the developer to fix it, in the same form as the options of turn 1; an option that is already there keeps its id. The developer goes back to the options, answers, and asks for the steps again (turn 2): write the fix then, not now. A problem in the code itself (not in how it is run) is an issue that no option fixes.
        """;

    public async Task<RunOptionsDiscovery> DiscoverAsync(DiscoverRunOptionsRequest request, CancellationToken cancellationToken)
    {
        var solutionDirectory = Path.GetDirectoryName(request.SolutionPath)!;
        var prompt = $"""
            Turn 1, discovery.

            Solution: {Path.GetFileName(request.SolutionPath)}
            Projects to run:
            {ProjectList(solutionDirectory, request.Projects)}
            """;

        var reply = await claude.CallAsync(
            new ClaudeCall(SystemPrompt, prompt, solutionDirectory) { Tools = ReadOnlyTools, TimeLimit = TimeLimit, KeepSession = true },
            cancellationToken);

        if (ParseJson(reply.Text) is not { } json)
            return new RunOptionsDiscovery(false, "Claude's answer is not valid JSON", null, null, null);

        using var document = JsonDocument.Parse(json);
        var root = document.RootElement;
        if (!root.TryGetProperty("options", out var options) || options.ValueKind != JsonValueKind.Array)
            return new RunOptionsDiscovery(false, "Claude's answer has no options", null, null, null);

        var summary = root.TryGetProperty("summary", out var s) ? s.GetString() : null;
        return new RunOptionsDiscovery(true, null, summary, options.GetRawText(), reply.SessionId);
    }

    public async Task<RunProfileProposal> ProposeAsync(ProposeRunProfileRequest request, CancellationToken cancellationToken)
    {
        var solutionDirectory = Path.GetDirectoryName(request.SolutionPath)!;
        // Complete on its own too, for when the session of turn 1 is gone.
        var prompt = $"""
            Turn 2, configuration.

            Solution: {Path.GetFileName(request.SolutionPath)}
            Profile: {request.Name}
            Projects to run:
            {ProjectList(solutionDirectory, request.Projects)}

            The options and the values the developer chose:
            ```json
            {request.Options}
            ```
            """;

        var reply = await CallResumingAsync(prompt, solutionDirectory, request.SessionId, cancellationToken);

        if (ParseJson(reply.Text) is not { } json)
            return new RunProfileProposal(false, "Claude's answer is not valid JSON", null);

        using var document = JsonDocument.Parse(json);
        if (!document.RootElement.TryGetProperty("steps", out var steps) || steps.ValueKind != JsonValueKind.Array)
            return new RunProfileProposal(false, "Claude's answer has no steps", null);

        return new RunProfileProposal(true, null, json, reply.SessionId);
    }

    public async Task<RunProfileReview> ReviewAsync(ReviewTryRunRequest request, CancellationToken cancellationToken)
    {
        var solutionDirectory = Path.GetDirectoryName(request.SolutionPath)!;
        var prompt = $"""
            Turn 3, review of a try run.

            Solution: {Path.GetFileName(request.SolutionPath)}
            Profile: {request.Name}
            Projects to run:
            {ProjectList(solutionDirectory, request.Projects)}

            The options and the values the developer chose:
            ```json
            {request.Options}
            ```

            The configuration that was run:
            ```json
            {request.Profile}
            ```

            How it went (outcome, the state of each step, the output):
            ```json
            {request.Result}
            ```
            """;

        var reply = await CallResumingAsync(prompt, solutionDirectory, request.SessionId, cancellationToken);
        if (ParseJson(reply.Text) is not { } json)
            return new RunProfileReview(false, "Claude's answer is not valid JSON", null, null);

        return new RunProfileReview(true, null, json, reply.SessionId);
    }

    // Goes on in the session of the turn before; when that is gone, the prompt holds enough to start fresh. The
    // session is kept either way, for the turn after.
    async Task<ClaudeReply> CallResumingAsync(string prompt, string solutionDirectory, string? sessionId, CancellationToken cancellationToken)
    {
        var call = new ClaudeCall(SystemPrompt, prompt, solutionDirectory) { Tools = ReadOnlyTools, TimeLimit = TimeLimit, KeepSession = true };
        try
        {
            return await claude.CallAsync(call with { Resume = sessionId }, cancellationToken);
        }
        catch (InvalidOperationException) when (sessionId != null && !cancellationToken.IsCancellationRequested)
        {
            return await claude.CallAsync(call, cancellationToken);
        }
    }

    static string ProjectList(string solutionDirectory, IReadOnlyList<string> projects) =>
        string.Join("\n", projects.Select(p => $"- {Path.GetRelativePath(solutionDirectory, p).Replace('\\', '/')}"));

    static string? ParseJson(string reply)
    {
        var match = JsonBlock().Match(reply);
        var json = (match.Success ? match.Groups[1].Value : reply).Trim();
        try
        {
            using var _ = JsonDocument.Parse(json);
            return json;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    [GeneratedRegex(@"```(?:json)?[ \t]*\r?\n(.*?)```", RegexOptions.Singleline)]
    private static partial Regex JsonBlock();
}
