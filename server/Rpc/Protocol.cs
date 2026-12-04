namespace Ide.Server.Rpc;

public record OpenWorkspaceRequest(string Path);
// Path is the .sln/.slnx/.csproj that was opened, which is also what Build builds.
public record WorkspaceInfo(string Name, string Path, IReadOnlyList<ProjectInfo> Projects, IReadOnlyList<string> Diagnostics);
// Runnable: it builds an executable, so it can be a run configuration.
public record ProjectInfo(string Name, string FilePath, string Directory, bool Runnable, IReadOnlyList<string> Files);

public record DocumentRequest(string Path);
public record UpdateDocumentRequest(string Path, string Text);
public record PositionRequest(string Path, int Offset);

public record SymbolInfo(string Name, string Kind, string Display, int SpanStart, int SpanLength);
public record ActionInfo(string Id, string Title);

public record RunActionRequest(string ActionId, string Path, int Offset);
public record TextEdit(int Start, int Length, string NewText);
public record ActionResult(bool Success, string? Message, IReadOnlyList<TextEdit> Edits);

public record GenerateMenu(string TypeName, IReadOnlyList<ActionInfo> Actions);
public record ValidateTypesRequest(string Path, int Offset, IReadOnlyList<string> Types);
public record ParameterSpec(string Type, string Name);
public record GenerateMethodRequest(
    string Path,
    int Offset,
    string Name,
    string ReturnType,
    IReadOnlyList<ParameterSpec> Parameters,
    string Visibility,
    bool IsStatic,
    bool IsAsync,
    string? Body = null);

public record MethodPreview(bool Success, string? Message, string? Method, string? Body);

public record SearchRequest(string Query);
public record SearchResult(string Kind, string Name, string Detail, string Path, int Offset);

public record DiagnosticInfo(
    string Path,
    string Id,
    string Severity,
    string Message,
    int Start,
    int Length,
    int Line,
    int Column,
    bool Unnecessary);

public record RenameFileRequest(string Path, string NewName);
public record RenameFileResult(string NewPath, WorkspaceInfo Workspace);

public record DiscoverRunOptionsRequest(string SolutionPath, IReadOnlyList<string> Projects);
// Options is JSON: the choices Claude found in this solution, each with its recommended value.
// SessionId lets the configure step continue with what Claude already read.
public record RunOptionsDiscovery(bool Success, string? Message, string? Summary, string? Options, string? SessionId);

// Options is JSON: the discovered options with the values the person chose.
public record ProposeRunProfileRequest(string SolutionPath, string Name, IReadOnlyList<string> Projects, string Options, string? SessionId);
// Profile is the JSON with envFile, env, steps and notes, as Claude wrote it.
public record RunProfileProposal(bool Success, string? Message, string? Profile);

// Message says why there is nowhere to go, like a symbol from a library without source.
public record DefinitionResult(string? Path, int Offset, string? Message);
public record UsagesResult(string? SymbolName, IReadOnlyList<Usage> Usages, string? Message);
// LineText is the whole line; Column is where the symbol starts in it (0-based), Length how long it is.
public record Usage(string Path, int Offset, int Line, int Column, int Length, string LineText, bool IsDefinition);
