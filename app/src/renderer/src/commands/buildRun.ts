import { openDocument, saveAll } from '../documents'
import { page, show, tabLabel } from '../ui/bottomPanel'
import { OutputView } from '../ui/outputView'
import { setStatus } from '../ui/status'
import type { ProcessKind, WorkspaceInfo } from '../../../shared/protocol'

// Build the opened solution and run one of its executable projects, with the output in the bottom panel.

const configSelect = document.getElementById('run-config') as HTMLSelectElement
const buildButton = document.getElementById('build') as HTMLButtonElement
const runButton = document.getElementById('run') as HTMLButtonElement
const stopButton = document.getElementById('stop') as HTMLButtonElement

const navigate = (path: string, line: number, column: number) => openDocument(path, { line, column })
const outputs: Record<ProcessKind, OutputView> = {
  build: new OutputView(page('build').querySelector('.output')!, navigate),
  run: new OutputView(page('run').querySelector('.output')!, navigate)
}
const active = new Set<ProcessKind>()

let workspace: WorkspaceInfo | null = null

export function initBuildRun() {
  buildButton.onclick = build
  runButton.onclick = run
  stopButton.onclick = stop
  configSelect.onchange = () => {
    if (workspace) localStorage.setItem(`runConfig:${workspace.path}`, configSelect.value)
  }

  window.ide.onProcessOutput((kind, text) => outputs[kind].append(text))
  window.ide.onProcessExit((kind, code) => {
    outputs[kind].flush()
    active.delete(kind)
    setState(kind, code === 0 ? 'ok' : code === null ? 'stopped' : 'failed')

    const what = kind === 'build' ? 'Build' : 'Run'
    setStatus(code === 0 ? `${what} finished` : code === null ? `${what} stopped` : `${what} failed (exit code ${code})`)
    updateButtons()
  })
  updateButtons()
}

// Called when a workspace opens: its runnable projects become the run configurations.
export function setWorkspace(info: WorkspaceInfo) {
  workspace = info
  const runnable = info.projects.filter((p) => p.runnable)
  configSelect.replaceChildren(
    ...runnable.map((p) => {
      const option = document.createElement('option')
      option.value = p.filePath
      option.textContent = p.name
      return option
    })
  )

  const saved = localStorage.getItem(`runConfig:${info.path}`)
  if (saved && runnable.some((p) => p.filePath === saved)) configSelect.value = saved
  updateButtons()
}

export async function build() {
  if (!workspace) return
  await saveAll()
  begin('build')
  setStatus(`Building ${workspace.name}...`)
  await window.ide.build(workspace.path)
}

export async function run() {
  const project = configSelect.value
  if (!project) return
  await saveAll()
  begin('run')
  setStatus(`Running ${configSelect.selectedOptions[0]?.textContent}...`)
  await window.ide.run(project)
}

// Stops what runs; when nothing runs but a build does, the build.
export async function stop() {
  const kind: ProcessKind | undefined = active.has('run') ? 'run' : active.has('build') ? 'build' : undefined
  if (kind) await window.ide.stop(kind)
}

function begin(kind: ProcessKind) {
  outputs[kind].clear()
  active.add(kind)
  setState(kind, 'running')
  show(kind)
  updateButtons()
}

function setState(kind: ProcessKind, state: 'running' | 'ok' | 'failed' | 'stopped') {
  const element = tabLabel(kind).querySelector<HTMLElement>('.state')!
  element.className = `state ${state}`
  element.textContent = { running: '●', ok: '✓', failed: '✖', stopped: '■' }[state]
}

function updateButtons() {
  buildButton.disabled = !workspace
  runButton.disabled = !configSelect.value
  configSelect.disabled = configSelect.options.length === 0
  stopButton.disabled = active.size === 0
}
