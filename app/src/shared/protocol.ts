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

export interface ServerApi {
  openWorkspace(req: { path: string }): WorkspaceInfo
  getDocumentText(req: { path: string }): string
  updateDocument(req: { path: string; text: string }): void
  saveDocument(req: { path: string }): void
  getSymbolAt(req: { path: string; offset: number }): SymbolInfo | null
  getActions(req: { path: string; offset: number }): ActionInfo[]
  runAction(req: { actionId: string; path: string; offset: number }): ActionResult
  getGenerateActions(req: { path: string; offset: number }): GenerateMenu | null
  getTypeNames(req: { path: string; offset: number }): string[]
  validateTypes(req: { path: string; offset: number; types: string[] }): boolean[]
  generateMethod(req: { path: string; offset: number; body?: string } & MethodSpec): ActionResult
  previewMethod(req: { path: string; offset: number } & MethodSpec): MethodPreview
  cancelPreview(req: Record<string, never>): void
  search(req: { query: string }): SearchResult[]
  goToDefinition(req: { path: string; offset: number }): DefinitionResult
  findUsages(req: { path: string; offset: number }): UsagesResult
  renameFile(req: { path: string; newName: string }): { newPath: string; workspace: WorkspaceInfo }
  deleteFile(req: { path: string }): WorkspaceInfo
  discoverRunOptions(req: { solutionPath: string; projects: string[] }): RunOptionsDiscovery
  // options is the JSON of the RunOption list with the chosen values.
  proposeRunProfile(req: { solutionPath: string; name: string; projects: string[]; options: string; sessionId: string | null }): RunProfileProposal
  cancelRunProfileCall(req: Record<string, never>): void
  getDiagnostics(req: { path: string }): DiagnosticInfo[]
  // null when a newer request replaced it.
  getSolutionDiagnostics(req: Record<string, never>): DiagnosticInfo[] | null
}

export type RpcMethod = keyof ServerApi
export type RpcParams<M extends RpcMethod> = Parameters<ServerApi[M]>[0]
export type RpcResult<M extends RpcMethod> = ReturnType<ServerApi[M]>

export type ProcessKind = 'build' | 'run'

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
}

export interface IdeBridge {
  rpc<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>>
  openFolder(): Promise<string | null>
  getLastWorkspace(): Promise<string | null>
  setLastWorkspace(path: string): Promise<void>
  showInFolder(path: string): Promise<void>
  // Only http and https.
  openExternal(url: string): Promise<void>
  build(path: string): Promise<void>
  run(projectPath: string): Promise<void>
  stop(kind: ProcessKind): Promise<void>
  readProfiles(solutionPath: string): Promise<RunProfilesFile>
  writeProfiles(solutionPath: string, profiles: RunProfilesFile): Promise<void>
  runProfile(solutionPath: string, name: string): Promise<void>
  onProcessOutput(listener: (kind: ProcessKind, text: string) => void): void
  // code is null when the process was killed.
  onProcessExit(listener: (kind: ProcessKind, code: number | null) => void): void
}
