namespace Ide.Server.Rpc;

public record OpenWorkspaceRequest(string Path);
// Path is the .sln/.slnx/.csproj that was opened, which is also what Build builds.
public record WorkspaceInfo(string Name, string Path, IReadOnlyList<ProjectInfo> Projects, IReadOnlyList<string> Diagnostics);
// Runnable: it builds an executable, so it can be a run configuration. References: names of the projects it references.
public record ProjectInfo(string Name, string FilePath, string Directory, bool Runnable, IReadOnlyList<string> Files, IReadOnlyList<string> References);

public record DocumentRequest(string Path);
public record UpdateDocumentRequest(string Path, string Text);
public record PositionRequest(string Path, int Offset);

public record SymbolInfo(string Name, string Kind, string Display, int SpanStart, int SpanLength);
// Detail is shown dimmed after the title, like the group a Roslyn action is in.
public record ActionInfo(string Id, string Title, string? Detail = null);
// Length is set for a selection.
public record ActionsRequest(string Path, int Offset, int Length = 0);
// Keep: to apply; otherwise only for the preview beside the menu.
public record CodeActionRequest(string Id, bool Keep);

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
public record RunProfileProposal(bool Success, string? Message, string? Profile, string? SessionId = null);

// Profile is the JSON with envFile, env and steps that was tried; Result the JSON of how the try run went.
public record ReviewTryRunRequest(string SolutionPath, string Name, IReadOnlyList<string> Projects, string Options, string Profile, string Result, string? SessionId);
// Review is JSON: ok, summary, issues and questions.
public record RunProfileReview(bool Success, string? Message, string? Review, string? SessionId);

// Message says why there is nowhere to go, like a symbol from a library without source.
// Line and Column (1-based) are set instead of Offset for source fetched through SourceLink, which is ReadOnly.
public record DefinitionResult(string? Path, int Offset, string? Message, int Line = 0, int Column = 0, bool ReadOnly = false);
public record UsagesResult(string? SymbolName, IReadOnlyList<Usage> Usages, string? Message);
// LineText is the whole line; Column is where the symbol starts in it (0-based), Length how long it is.
public record Usage(string Path, int Offset, int Line, int Column, int Length, string LineText, bool IsDefinition);

public record SelectionRequest(string Path, int Start, int Length);
// What Extract method would make of a selection, for the dialog.
public record ExtractMethodAnalysis(
    bool Success,
    string? Message,
    string? ReturnType,
    IReadOnlyList<ExtractParameter> Parameters,
    bool CanBeStatic,
    bool MustBeStatic);
public record ExtractParameter(string Name, string Type);
// Apply false only builds the method, for the preview. MethodText: the method as the person edited it in the
// preview; then its name, parameter order and modifiers count, and it goes in as written.
public record ExtractMethodRequest(
    string Path,
    int Start,
    int Length,
    string Name,
    IReadOnlyList<string> ParameterOrder,
    string Visibility,
    bool IsStatic,
    bool Apply,
    string? MethodText = null);
// NameOffsets: where the new method's name is in the text after the edits (declaration first, then the call),
// so the app can let it be renamed in place.
// ParameterOffsets: per parameter, where its name is in the new method (declaration first, then its uses).
public record ExtractMethodResult(
    bool Success,
    string? Message,
    string? MethodText,
    IReadOnlyList<TextEdit> Edits,
    IReadOnlyList<int>? NameOffsets = null,
    IReadOnlyList<IReadOnlyList<int>>? ParameterOffsets = null);

// OpenPaths: files open in the app. Changes to those come back as edits; files that are not open are written to disk.
public record CreateDependencyRequest(string Path, int Offset, string InterfaceName, IReadOnlyList<string> OpenPaths);
public record FileEdits(string Path, IReadOnlyList<TextEdit> Edits);
// Edits are for the file the request came from; CreatedFiles are new files, already on disk.
// WrittenFiles are files that were not open and were changed on disk directly, with their text before and after,
// so the app can undo it.
// DeletedFiles are gone from disk, with the text they had.
public record MultiFileResult(
    bool Success,
    string? Message,
    IReadOnlyList<TextEdit> Edits,
    IReadOnlyList<FileEdits> OpenFileEdits,
    IReadOnlyList<string> CreatedFiles,
    WorkspaceInfo? Workspace,
    IReadOnlyList<WrittenFile>? WrittenFiles = null,
    IReadOnlyList<DeletedFile>? DeletedFiles = null);
public record WrittenFile(string Path, string Before, string After);
public record DeletedFile(string Path, string Text);
public record CreateFileRequest(string Path, string Text);

// Pushed to the app while the server works on something slow. Fraction is null when how far it is is not known.
public record ProgressNotification(string Id, string Label, double? Fraction, bool Done);

// Spans of names that get their own color: Starts, Lengths and Kinds side by side, Kinds as in Classification.Kinds.
public record ClassificationResult(IReadOnlyList<int> Starts, IReadOnlyList<int> Lengths, IReadOnlyList<int> Kinds);

// A typing trigger fired at Offset (where the cursor is after typing it), like `///` above a method.
public record TriggerRequest(string Path, int Offset, string Trigger);
// Cursor is where the cursor goes in the text after the edits; -1 when the trigger does not apply here.
public record TriggerResult(IReadOnlyList<TextEdit> Edits, int Cursor);

// Markdown for the hover tooltip; null when there is nothing to show.
public record HoverResult(string? Markdown, int SpanStart, int SpanLength);

// TriggerCharacter is the character typed that asked for completion, or null when asked for explicitly (Ctrl+Space).
public record CompletionRequest(string Path, int Offset, string? TriggerCharacter);
// Items share one replacement span. ListId and the item's index identify it when its details are asked for.
// Context says where the cursor is for live templates: "member" (in a type body), "statement" (in a body of
// code) or "none"; TypeName is the type it is in.
public record CompletionList(int ListId, int SpanStart, int SpanLength, IReadOnlyList<CompletionEntry> Items, string Context = "none", string? TypeName = null);
public record TemplateContext(string Context, string? TypeName);
// CommitCharacters accept the item when typed, after which the character is typed too; null when only Enter and Tab do.
public record CompletionEntry(string Label, string? LabelSuffix, string? Description, string Kind, string FilterText, string SortText, bool Preselect, string? CommitCharacters);
public record CompletionDetailsRequest(int ListId, int Index);
// The full text change of the item, with what else it changes (a using directive) as AdditionalEdits.
public record CompletionDetails(string? Documentation, string? InsertText, IReadOnlyList<TextEdit> AdditionalEdits);
public record Stylesheet(string Path, string Text);
// Url as it is written in From, a stylesheet or markup file.
public record AssetRequest(string From, string Url);
// Styles is the .razor.css beside it.
// Code: its .razor.cs, null without one.
public record RazorComponent(string Name, string Path, string Text, string? Styles, string? Code);
// Path and Offset are where the tag is used first, as an example of what goes in it.
public record ElementUsage(string Tag, string Classes, int Count, string Path, int Offset);

// The overloads of the call the cursor is in, with which one and which parameter it is at; null outside a call.
public record SignatureHelpResult(IReadOnlyList<SignatureEntry> Signatures, int ActiveSignature, int ActiveParameter);
// Parameters are the [start, end) of each parameter within Label.
public record SignatureEntry(string Label, string? Documentation, IReadOnlyList<SignatureParameter> Parameters);
public record SignatureParameter(int Start, int End, string? Documentation);

// What Create dependency would do, to look at before applying: the new files whole, and per changed file the
// lines that change with a line of context. Kind is " ", "-", "+", or "~" for skipped lines between changes.
// What a change across files would do. Usages are places that will break (Safe delete of something still used).
// Removed lists what goes (declarations, arguments), to navigate to; Suggestions are what is left unused by
// it, to delete along (Safe delete).
public record ChangeProposal(
    bool Success,
    string? Message,
    int ProposalId,
    IReadOnlyList<NewFilePreview> NewFiles,
    IReadOnlyList<FileChangePreview> Changes,
    IReadOnlyList<string> DeletedFiles,
    IReadOnlyList<Usage> Usages,
    IReadOnlyList<Usage>? Removed = null,
    IReadOnlyList<CleanupSuggestion>? Suggestions = null,
    IReadOnlyList<CleanupSuggestion>? Lines = null,
    IReadOnlyList<string>? EmptyFiles = null,
    bool RemoveEmptyFiles = true);
// Id identifies the symbol across requests (a documentation comment id); Included when it is part of this proposal.
public record CleanupSuggestion(string Id, string Label, Usage Location, bool Included);
// AlsoDelete: ids of unused members to delete along. Keep: ids of lines that use it to leave in place (they break).
public record SafeDeleteRequest(string Path, int Offset, IReadOnlyList<string>? AlsoDelete = null, IReadOnlyList<string>? Keep = null, bool RemoveEmptyFiles = true);
public record NewFilePreview(string Path, string Text);
public record FileChangePreview(string Path, IReadOnlyList<DiffLine> Lines);
public record DiffLine(string Kind, string Text);
public record ApplyProposalRequest(int ProposalId, IReadOnlyList<string> OpenPaths);

// Where F12 can go: one target goes straight there, several (an interface and its implementations) are a choice.
public record DefinitionTargets(IReadOnlyList<DefinitionTarget> Targets, string? Message);
// Line and Column (1-based) are set for library source from SourceLink, which is ReadOnly; Offset otherwise.
public record DefinitionTarget(string Label, string Detail, string Path, int Offset, int Line, int Column, bool ReadOnly);

// Ctrl+Shift+F: text in every file of the solution, open edits included.
public record FindInFilesRequest(string Query, bool MatchCase, bool WholeWord, bool Regex);
// Truncated is set when there were more matches than are returned.
public record FindInFilesResult(IReadOnlyList<Usage> Matches, bool Truncated, string? Message);

public record RenameRequest(string Path, int Offset, string NewName);

// A PackageReference of a project. Version is empty when it is not in the project files; Central: it comes from
// Directory.Packages.props.
public record InstalledPackage(string Id, string Version, string Project, string ProjectPath, bool Central);
public record PackageSearchRequest(string Query, bool Prerelease);
// Version is the newest one.
public record PackageSearchResult(string Id, string Version, string Description, string Authors, long TotalDownloads, bool Verified, string ProjectUrl);
public record PackageRequest(string Id);
public record PackageVersion(string Id, string Version);
public record LatestPackagesRequest(IReadOnlyList<PackageVersion> Packages);

public record RereadRequest(IReadOnlyList<string> Paths);
// Reload: the solution has to be opened again. Otherwise Workspace is the explorer's view as it is now.
public record RereadResult(bool Reload, WorkspaceInfo? Workspace);
