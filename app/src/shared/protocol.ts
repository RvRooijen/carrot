// Mirrors server/Protocol.cs. Keys are RPC method names on the server.

export interface WorkspaceInfo {
  name: string
  // The .sln/.slnx/.csproj that was opened; what Build builds.
  path: string
  projects: ProjectInfo[]
  diagnostics: string[]
}

export interface ProjectInfo {
  name: string
  filePath: string
  directory: string
  // Builds an executable, so it can be a run configuration.
  runnable: boolean
  files: string[]
  // Names of the projects it references.
  references: string[]
}

export interface SymbolInfo {
  name: string
  kind: string
  display: string
  spanStart: number
  spanLength: number
}

export interface ActionInfo {
  id: string
  title: string
  // Shown dimmed after the title, like the file of a target.
  detail?: string
}

export interface TextEdit {
  start: number
  length: number
  newText: string
}

export interface ActionResult {
  success: boolean
  message: string | null
  edits: TextEdit[]
}

export interface GenerateMenu {
  typeName: string
  actions: ActionInfo[]
}

export interface ParameterSpec {
  type: string
  name: string
}

export interface MethodSpec {
  name: string
  returnType: string
  parameters: ParameterSpec[]
  visibility: string
  isStatic: boolean
  isAsync: boolean
}

export interface MethodPreview {
  success: boolean
  message: string | null
  method: string | null
  body: string | null
}

export interface SearchResult {
  kind: string
  name: string
  detail: string
  path: string
  offset: number
}

export interface DiagnosticInfo {
  path: string
  id: string
  severity: 'error' | 'warning' | 'info' | 'hidden'
  message: string
  start: number
  length: number
  line: number
  column: number
  unnecessary: boolean
}

export interface DefinitionResult {
  path: string | null
  offset: number
  // Set instead of offset for library source fetched through SourceLink (1-based); that file is readOnly.
  line: number
  column: number
  readOnly: boolean
  // Why there is nowhere to go, like a symbol from a library without source.
  message: string | null
}

export interface Usage {
  path: string
  offset: number
  line: number
  // Where the symbol starts in lineText (0-based) and how long it is.
  column: number
  length: number
  lineText: string
  isDefinition: boolean
}

export interface UsagesResult {
  symbolName: string | null
  usages: Usage[]
  message: string | null
}

export interface ExtractParameter {
  name: string
  type: string
}

export interface ExtractMethodAnalysis {
  success: boolean
  message: string | null
  returnType: string | null
  parameters: ExtractParameter[]
  canBeStatic: boolean
  mustBeStatic: boolean
}

export interface ExtractMethodOptions {
  name: string
  parameterOrder: string[]
  visibility: string
  isStatic: boolean
}

export interface ExtractMethodResult {
  success: boolean
  message: string | null
  methodText: string | null
  edits: TextEdit[]
  // Where the new method's name is after the edits: the declaration, then the call.
  nameOffsets: number[] | null
  // Per parameter, where its name is in the new method: the declaration, then its uses.
  parameterOffsets: number[][] | null
}

export interface FileEdits {
  path: string
  edits: TextEdit[]
}

// For refactorings across files. edits are for the file the request came from; createdFiles are already on disk.
export interface MultiFileResult {
  success: boolean
  message: string | null
  edits: TextEdit[]
  openFileEdits: FileEdits[]
  createdFiles: string[]
  workspace: WorkspaceInfo | null
  // Files that were not open and were changed on disk, with their text before and after.
  writtenFiles: { path: string; before: string; after: string }[] | null
  // Gone from disk, with the text they had.
  deletedFiles: { path: string; text: string }[] | null
}

// Names Roslyn knows the kind of, side by side; kinds index into ['type', 'interface', 'parameter', 'local', 'method', 'member', 'keyword', 'string', 'number', 'comment'].
export interface ClassificationResult {
  starts: number[]
  lengths: number[]
  kinds: number[]
}

export interface CompletionEntry {
  label: string
  labelSuffix: string | null
  description: string | null
  kind: string
  filterText: string
  sortText: string
  preselect: boolean
  // Typing one of these accepts the item first; null when only Enter and Tab do.
  commitCharacters: string | null
}

// All items replace the same span; listId and an item's index ask for its details.
export interface CompletionList {
  listId: number
  spanStart: number
  spanLength: number
  items: CompletionEntry[]
  // Where the cursor is, for live templates, and the type it is in.
  context: TemplateContextKind
  typeName: string | null
}

export type TemplateContextKind = 'member' | 'statement' | 'none'


export interface CompletionDetails {
  documentation: string | null
  // null: the label is what gets typed.
  insertText: string | null
  // What else accepting it changes, like adding a using directive.
  additionalEdits: TextEdit[]
}

export interface Stylesheet {
  path: string
  text: string
}

// styles: the .razor.css beside it.
export interface RazorComponent {
  name: string
  path: string
  text: string
  styles: string | null
  // Its .razor.cs, null without one.
  code: string | null
}

// An element with classes as it is used in the project; path and offset are where that is first.
export interface ElementUsage {
  tag: string
  classes: string
  count: number
  path: string
  offset: number
}

// Parameters are [start, end) within the label.
export interface SignatureEntry {
  label: string
  documentation: string | null
  parameters: { start: number; end: number; documentation: string | null }[]
}

export interface SignatureHelpResult {
  signatures: SignatureEntry[]
  activeSignature: number
  activeParameter: number
}

// What a multi-file change would do, to look at before applying. A diff line's kind is ' ', '-', '+',
// or '~' for skipped unchanged lines.
export interface ChangeProposal {
  success: boolean
  message: string | null
  proposalId: number
  newFiles: { path: string; text: string }[]
  changes: { path: string; lines: { kind: ' ' | '-' | '+' | '~'; text: string }[] }[]
  deletedFiles: string[]
  // Places that will break, like what still uses something being deleted.
  usages: Usage[]
  // What goes (declarations, arguments), to look at first.
  removed: Usage[] | null
  // What is left unused by it, to delete along; included when part of this proposal.
  suggestions: Choice[] | null
  // Lines that use what is deleted, going along unless unticked.
  lines: Choice[] | null
  // Files left empty, and whether they are deleted.
  emptyFiles: string[] | null
  removeEmptyFiles: boolean
}

export interface Choice {
  id: string
  label: string
  location: Usage
  included: boolean
}

export interface SafeDeleteChoices {
  alsoDelete: string[]
  keep: string[]
  removeEmptyFiles: boolean
}

// Where F12 can go; several when it is an interface or abstract and has implementations to choose from.
// line and column (1-based) are set instead of offset for library source, which is readOnly.
export interface DefinitionTarget {
  label: string
  detail: string
  path: string
  offset: number
  line: number
  column: number
  readOnly: boolean
}

export interface ServerApi {
  openWorkspace(req: { path: string }): WorkspaceInfo
  getDocumentText(req: { path: string }): string
  updateDocument(req: { path: string; text: string }): void
  saveDocument(req: { path: string }): void
  getSymbolAt(req: { path: string; offset: number }): SymbolInfo | null
  // length: of the selection, for its actions.
  getActions(req: { path: string; offset: number; length?: number }): ActionInfo[]
  // A Roslyn action from getActions as a proposal; keep false only to look at, beside the menu.
  proposeCodeAction(req: { id: string; keep: boolean }): ChangeProposal
  // Cancels the action the person is waiting on (runAction, generateMethod, createDependency).
  cancelUserRequest(req: Record<string, never>): void
  getClassifications(req: { path: string }): ClassificationResult
  // triggerCharacter: what was typed to ask for completion, null when asked for explicitly.
  getCompletions(req: { path: string; offset: number; triggerCharacter: string | null }): CompletionList
  getCompletionDetails(req: { listId: number; index: number }): CompletionDetails
  // The stylesheets that apply to a markup file, in the order they are linked.
  getStylesheets(req: { path: string }): Stylesheet[]
  // An image or font of the project as a data: url; null when it is not there.
  getAsset(req: { from: string; url: string }): string | null
  // The components a Razor file can use, as far as their source is in the solution.
  getComponents(req: { path: string }): RazorComponent[]
  // Most used first.
  getMarkupElements(req: { path: string }): ElementUsage[]
  getTemplateContext(req: { path: string; offset: number }): { context: TemplateContextKind; typeName: string | null }
  // null outside a call.
  getSignatureHelp(req: { path: string; offset: number }): SignatureHelpResult | null
  // markdown is null when there is nothing to show.
  getHover(req: { path: string; offset: number }): { markdown: string | null; spanStart: number; spanLength: number }
  // cursor is where the cursor goes after the edits, -1 when the trigger does not apply there.
  expandTrigger(req: { path: string; offset: number; trigger: string }): { edits: TextEdit[]; cursor: number }
  runAction(req: { actionId: string; path: string; offset: number }): ActionResult
  getGenerateActions(req: { path: string; offset: number }): GenerateMenu | null
  getTypeNames(req: { path: string; offset: number }): string[]
  validateTypes(req: { path: string; offset: number; types: string[] }): boolean[]
  generateMethod(req: { path: string; offset: number; body?: string } & MethodSpec): ActionResult
  previewMethod(req: { path: string; offset: number } & MethodSpec): MethodPreview
  cancelPreview(req: Record<string, never>): void
  search(req: { query: string }): SearchResult[]
  // truncated: there were more matches than came back.
  findInFiles(req: { query: string; matchCase: boolean; wholeWord: boolean; regex: boolean }): { matches: Usage[]; truncated: boolean; message: string | null }
  goToDefinition(req: { path: string; offset: number }): DefinitionResult
  getDefinitionTargets(req: { path: string; offset: number }): { targets: DefinitionTarget[]; message: string | null }
  // Works out Create dependency without writing anything; applyDependency writes it.
  proposeDependency(req: { path: string; offset: number; interfaceName: string; openPaths: string[] }): ChangeProposal
  // alsoDelete: unused members to delete along; keep: lines to leave (they break).
  proposeRename(req: { path: string; offset: number; newName: string }): ChangeProposal
  proposeMoveToFile(req: { path: string; offset: number }): ChangeProposal
  // The @code block of a .razor file to its .razor.cs.
  moveCodeBehind(req: { path: string; offset: number }): MultiFileResult
  // Claude finds where a new, unused type belongs in the solution and changes that code to use it.
  proposeIntegration(req: { path: string; offset: number }): ChangeProposal
  cancelIntegration(req: Record<string, never>): void
  proposeSafeDelete(req: { path: string; offset: number } & Partial<SafeDeleteChoices>): ChangeProposal
  // Applies the proposal shown last. openPaths: files the app holds; changes to the others are written to disk.
  applyProposal(req: { proposalId: number; openPaths: string[] }): MultiFileResult
  discardProposal(req: Record<string, never>): void
  analyzeExtractMethod(req: { path: string; start: number; length: number }): ExtractMethodAnalysis
  // apply false only builds the method text, for the preview.
  // methodText: the method as edited in the preview; its name, parameter order and modifiers then count.
  extractMethod(req: { path: string; start: number; length: number; apply: boolean; methodText?: string } & ExtractMethodOptions): ExtractMethodResult
  findUsages(req: { path: string; offset: number }): UsagesResult
  renameFile(req: { path: string; newName: string }): { newPath: string; workspace: WorkspaceInfo }
  deleteFile(req: { path: string }): WorkspaceInfo
  createFile(req: { path: string; text: string }): WorkspaceInfo
  discoverRunOptions(req: { solutionPath: string; projects: string[] }): RunOptionsDiscovery
  // options is the JSON of the RunOption list with the chosen values.
  proposeRunProfile(req: { solutionPath: string; name: string; projects: string[]; options: string; sessionId: string | null }): RunProfileProposal
  // After a try run: what went wrong, what Claude would change and what it needs to know for that.
  reviewTryRun(req: { solutionPath: string; name: string; projects: string[]; options: string; profile: string; result: string; sessionId: string | null }): RunProfileReview
  cancelRunProfileCall(req: Record<string, never>): void
  getDiagnostics(req: { path: string }): DiagnosticInfo[]
  // null when a newer request replaced it.
  getSolutionDiagnostics(req: Record<string, never>): DiagnosticInfo[] | null
  // After files changed on disk outside the editor, like by git. reload: the solution has to be opened again, as a
  // project or which files it has changed. Otherwise workspace is the explorer's view as it is now.
  rereadDocuments(req: { paths: string[] }): { reload: boolean; workspace: WorkspaceInfo | null }
  getInstalledPackages(req: Record<string, never>): InstalledPackage[]
  // On nuget.org.
  searchPackages(req: { query: string; prerelease: boolean }): PackageSearchResult[]
  // Newest first; empty for a package that is not on nuget.org.
  getPackageVersions(req: { id: string }): string[]
  // The newest version of each, without the ones that are not on nuget.org.
  getLatestPackageVersions(req: { packages: PackageVersion[] }): PackageVersion[]
}

// A PackageReference of a project. version is empty when it is not in the project files; central: it comes from
// Directory.Packages.props.
export interface InstalledPackage {
  id: string
  version: string
  project: string
  projectPath: string
  central: boolean
}

// version is the newest one.
export interface PackageSearchResult {
  id: string
  version: string
  description: string
  authors: string
  totalDownloads: number
  verified: boolean
  projectUrl: string
}

export interface PackageVersion {
  id: string
  version: string
}

// code is -1 when git could not be started.
export interface GitResult {
  code: number
  out: string
  err: string
}

// What dotnet does with packages. install: version null is the newest, and it also changes the version of a package that
// is there. restore: path is a project or the solution.
export type PackageCommand =
  | { kind: 'install'; projectPath: string; id: string; version: string | null }
  | { kind: 'remove'; projectPath: string; id: string }
  | { kind: 'restore'; path: string }

export type RpcMethod = keyof ServerApi
export type RpcParams<M extends RpcMethod> = Parameters<ServerApi[M]>[0]
export type RpcResult<M extends RpcMethod> = ReturnType<ServerApi[M]>

export type ProcessKind = 'build' | 'run'

// Pushed by the server while it works on something slow; fraction is null when how far it is is not known.
export interface ProgressNotification {
  id: string
  label: string
  fraction: number | null
  done: boolean
}

// .ide/run-profiles.json next to the solution. Paths in it are relative to the solution folder.
export interface RunProfilesFile {
  profiles: RunProfile[]
}

export interface RunProfile {
  name: string
  // Relative paths of the projects the profile was configured for.
  projects: string[]
  // What Claude found to choose from in the solution, with the values chosen.
  options: RunOption[]
  envFile?: string
  env?: Record<string, string>
  steps: RunStep[]
  notes?: string[]
}

export type RunOption = { id: string; label: string; reason?: string } & (
  | { kind: 'toggle'; value: boolean }
  | { kind: 'choice'; value: string; choices: string[] }
  | { kind: 'text'; value: string }
)

// Commands run in a shell and must finish; projects are started with dotnet run and keep running.
export type RunStep =
  | { kind: 'command'; name: string; command: string; cwd?: string }
  | {
      kind: 'project'
      name: string
      project: string
      launchProfile?: string
      environment?: string
      env?: Record<string, string>
      args?: string[]
      // A regex for the line it prints once it is up, like "Now listening on". A try run waits for it.
      ready?: string
    }

// One run of a profile from its dialog, to see if it comes up.
export interface TryRunResult {
  outcome: 'ready' | 'failed' | 'exited' | 'timeout'
  steps: TryRunStep[]
  // Without colors; the middle left out when it is long.
  output: string
}

export interface TryRunStep {
  name: string
  kind: 'command' | 'project'
  state: 'not started' | 'started' | 'ready' | 'done' | 'failed' | 'exited'
  ready: string | null
  exitCode?: number | null
}

export interface RunProfileReview {
  success: boolean
  message: string | null
  // JSON with ok, summary, issues and questions (RunOption list).
  review: string | null
  sessionId: string | null
}

export interface RunOptionsDiscovery {
  success: boolean
  message: string | null
  summary: string | null
  // JSON list of RunOption.
  options: string | null
  // Lets the configure call continue with what Claude already read.
  sessionId: string | null
}

export interface RunProfileProposal {
  success: boolean
  message: string | null
  // JSON with envFile, env, steps and notes.
  profile: string | null
  // For a try run after it: Claude goes on with what it read and wrote.
  sessionId: string | null
}

export interface IdeBridge {
  rpc<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>>
  openProject(): Promise<string | null>
  getLastWorkspace(): Promise<string | null>
  setLastWorkspace(path: string): Promise<void>
  // What Settings changes, as stored; synchronous, as the editor needs it to start with.
  readPreferences(): unknown
  writePreferences(preferences: unknown): Promise<void>
  showInFolder(path: string): Promise<void>
  // Only http and https.
  openExternal(url: string): Promise<void>
  build(path: string): Promise<void>
  // With the output in the Build panel. Resolves with the exit code, null when it was stopped.
  packages(command: PackageCommand): Promise<number | null>
  // git in a folder, with what it printed. binary: the output and input byte for byte, a character per byte.
  git(cwd: string, args: string[], input?: string, binary?: boolean): Promise<GitResult>
  // With the output in the Build panel. Resolves with the exit code, null when it was stopped.
  gitCommand(cwd: string, args: string[]): Promise<number | null>
  run(projectPath: string): Promise<void>
  stop(kind: ProcessKind): Promise<void>
  readProfiles(solutionPath: string): Promise<RunProfilesFile>
  writeProfiles(solutionPath: string, profiles: RunProfilesFile): Promise<void>
  runProfile(solutionPath: string, name: string): Promise<void>
  // The profile as the dialog has it, not as saved.
  tryRunProfile(solutionPath: string, profile: RunProfile): Promise<TryRunResult>
  onProcessOutput(listener: (kind: ProcessKind, text: string) => void): void
  // code is null when the process was killed.
  onProcessExit(listener: (kind: ProcessKind, code: number | null) => void): void
  onServerProgress(listener: (progress: ProgressNotification) => void): void
  // The mouse's back and forward buttons.
  onNavigate(listener: (direction: 'back' | 'forward') => void): void
  // Closing the window asks which files have unsaved changes, and may ask to save them all.
  onCloseRequested(dirtyPaths: () => string[], saveAll: () => Promise<void>): void
}
