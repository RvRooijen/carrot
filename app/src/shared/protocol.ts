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
  getDiagnostics(req: { path: string }): DiagnosticInfo[]
  // null when a newer request replaced it.
  getSolutionDiagnostics(req: Record<string, never>): DiagnosticInfo[] | null
}

export type RpcMethod = keyof ServerApi
export type RpcParams<M extends RpcMethod> = Parameters<ServerApi[M]>[0]
export type RpcResult<M extends RpcMethod> = ReturnType<ServerApi[M]>

export type ProcessKind = 'build' | 'run'

export interface IdeBridge {
  rpc<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>>
  openFolder(): Promise<string | null>
  getLastWorkspace(): Promise<string | null>
  setLastWorkspace(path: string): Promise<void>
  build(path: string): Promise<void>
  run(projectPath: string): Promise<void>
  stop(kind: ProcessKind): Promise<void>
  onProcessOutput(listener: (kind: ProcessKind, text: string) => void): void
  // code is null when the process was killed.
  onProcessExit(listener: (kind: ProcessKind, code: number | null) => void): void
}
