import { openDocument, saveAll } from '../documents'
import { page, show, tabLabel } from '../ui/bottomPanel'
import { icons } from '../ui/icons'
import { OutputView } from '../ui/outputView'
import { showProfileDialog } from '../ui/profileDialog'
import { RunConfigPicker } from '../ui/runConfigPicker'
import { beginProgress, endProgress } from '../ui/progress'
import { setStatus } from '../ui/status'
import type { PackageCommand, ProcessKind, RunProfile, RunProfilesFile, WorkspaceInfo } from '../../../shared/protocol'

// Build the solution or a project, and run a project or a run profile, with the output in the bottom panel.
// Run configurations are the saved run profiles plus every executable project.

const runButton = document.getElementById('run') as HTMLButtonElement
const picker = new RunConfigPicker(document.getElementById('run-config') as HTMLButtonElement, {
  onChange: (value) => {
    if (workspace) localStorage.setItem(`runConfig:${workspace.path}`, value)
    updateButtons()
  },
  onEdit: (value) => editProfile(value.slice('profile:'.length)),
  onNew: () => editProfile(null)
})

const navigate = (path: string, line: number, column: number) => openDocument(path, { line, column })
const outputs: Record<ProcessKind, OutputView> = {
  build: new OutputView(page('build').querySelector('.output')!, navigate),
  run: new OutputView(page('run').querySelector('.output')!, navigate)
}
const active = new Set<ProcessKind>()
// The profile dialog shows the output of its try run too.
const runListeners = new Set<(text: string) => void>()

let workspace: WorkspaceInfo | null = null
let profiles: RunProfilesFile = { profiles: [] }

export function initBuildRun() {
  runButton.onclick = () => (active.has('run') ? stop() : run())

  window.ide.onProcessOutput((kind, text) => {
    outputs[kind].append(text)
    if (kind === 'run') for (const listener of runListeners) listener(text)
  })
  window.ide.onProcessExit((kind, code) => {
    if (kind === 'build' && buildProgress) endProgress(buildProgress)
    outputs[kind].flush()
    active.delete(kind)
    setState(kind, code === 0 ? 'ok' : code === null ? 'stopped' : 'failed')

    const what = kind === 'build' ? buildName : 'Run'
    setStatus(code === 0 ? `${what} finished` : code === null ? `${what} stopped` : `${what} failed (exit code ${code})`)
    updateButtons()
  })
  updateButtons()
}

// Called when a workspace opens.
export async function setWorkspace(info: WorkspaceInfo) {
  workspace = info
  profiles = await window.ide.readProfiles(info.path).catch(() => ({ profiles: [] }))
  renderConfigs(localStorage.getItem(`runConfig:${info.path}`))
}

export async function build() {
  if (workspace) await buildPath(workspace.path, workspace.name)
}

// The solution or one project.
// A build ends; a run keeps going, so only builds show in the loading bar.
let buildProgress: string | null = null
// What is in the Build panel: a build, or what dotnet does with packages.
let buildName = 'Build'

export async function buildPath(path: string, name: string) {
  await saveAll()
  begin('build')
  buildName = 'Build'
  if (buildProgress) endProgress(buildProgress)
  buildProgress = beginProgress(`Building ${name}`)
  setStatus(`Building ${name}...`)
  await window.ide.build(path)
}

// Install, remove or restore packages, with the output where that of a build is. name: what it is called when it is
// done, like Restore. Resolves with the exit code, null when it was stopped.
export async function runPackages(name: string, label: string, command: PackageCommand) {
  await saveAll()
  begin('build')
  buildName = name
  if (buildProgress) endProgress(buildProgress)
  buildProgress = beginProgress(label)
  setStatus(`${label}...`)
  try {
    return await window.ide.packages(command)
  } catch (error) {
    endProgress(buildProgress)
    active.delete('build')
    setState('build', 'failed')
    setStatus(String(error))
    return null
  }
}

export async function run() {
  const value = picker.value
  if (!value || !workspace) return

  await saveAll()
  begin('run')
  setStatus(`Running ${picker.label}...`)
  try {
    if (value.startsWith('profile:')) await window.ide.runProfile(workspace.path, value.slice('profile:'.length))
    else await window.ide.run(value.slice('project:'.length))
  } catch (error) {
    active.delete('run')
    setState('run', 'failed')
    setStatus(String(error))
    updateButtons()
  }
}

// Run a project from the explorer: it also becomes the selected run configuration.
export async function runProject(projectPath: string) {
  picker.select(`project:${projectPath}`)
  if (picker.value === `project:${projectPath}`) await run()
}

export function isRunnable(projectPath: string) {
  return workspace?.projects.some((p) => p.filePath === projectPath && p.runnable) ?? false
}

// Stops what runs; when nothing runs but a build does, the build.
export async function stop() {
  const kind: ProcessKind | undefined = active.has('run') ? 'run' : active.has('build') ? 'build' : undefined
  if (kind) await window.ide.stop(kind)
}

// name null: a new profile.
async function editProfile(name: string | null) {
  if (!workspace) return
  const existing = profiles.profiles.find((p) => p.name === name)
  const profile: RunProfile = existing
    ? structuredClone(existing)
    : { name: newProfileName(), projects: [], options: [], steps: [] }

  const result = await showProfileDialog({
    workspace,
    profile,
    isNew: !existing,
    otherNames: profiles.profiles.filter((p) => p !== existing).map((p) => p.name),
    tryRun,
    onRunOutput: (listener) => {
      runListeners.add(listener)
      return () => runListeners.delete(listener)
    }
  })
  if (!result) return

  const others = profiles.profiles.filter((p) => p !== existing)
  const updated: RunProfilesFile = {
    profiles: result.action === 'delete' ? others : existing ? profiles.profiles.map((p) => (p === existing ? result.profile : p)) : [...others, result.profile]
  }
  await window.ide.writeProfiles(workspace.path, updated)
  profiles = updated

  const selected = result.action === 'save' ? `profile:${result.profile.name}` : picker.value
  renderConfigs(selected)
  picker.select(picker.value)
}

// From the profile dialog: the profile as it is there, once, with the output in the run panel.
async function tryRun(profile: RunProfile) {
  await saveAll()
  begin('run')
  setStatus(`Trying ${profile.name}...`)
  return window.ide.tryRunProfile(workspace!.path, profile)
}

function newProfileName() {
  let name = 'New profile'
  for (let i = 2; profiles.profiles.some((p) => p.name === name); i++) name = `New profile ${i}`
  return name
}

function renderConfigs(selected: string | null) {
  const runnable = workspace?.projects.filter((p) => p.runnable) ?? []
  picker.set(
    [
      ...profiles.profiles.map((p) => ({ value: `profile:${p.name}`, label: p.name, group: 'Profiles' as const })),
      ...runnable.map((p) => ({ value: `project:${p.filePath}`, label: p.name, group: 'Projects' as const }))
    ],
    selected
  )
  updateButtons()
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

// The run button is a stop button while something runs.
function updateButtons() {
  const running = active.has('run')
  runButton.innerHTML = running ? icons.stop : icons.play
  runButton.classList.toggle('run', !running)
  runButton.classList.toggle('stop', running)
  runButton.title = running ? 'Stop (Ctrl+F2)' : 'Run (Shift+F10)'
  runButton.disabled = !running && !picker.value
  picker.disabled = !workspace
}
