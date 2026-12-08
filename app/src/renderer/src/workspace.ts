import { setWorkspace } from './commands/buildRun'
import { closeAll, loadDocument, refreshDocument, rereadFromDisk, saveAll } from './documents'
import { setRepoFolder } from './git'
import { rpc } from './rpc'
import { scheduleSolutionRefresh } from './ui/problems'
import { gitPage } from './ui/gitTab'
import { nugetPage, workspaceChanged } from './ui/nugetTab'
import { previewPage } from './ui/previewTab'
import { renderSidebar } from './ui/sidebar'
import { setStatus } from './ui/status'
import { dirtyPaths, restoreTabsState, saveTabsState, type SavedTabs } from './ui/tabs'

let workspaceFolder: string | null = null

export async function openLastWorkspace() {
  const folder = await window.ide.getLastWorkspace()
  if (folder) await openWorkspace(folder)
}

// A .slnx, .sln or .csproj; the last one opened (or an older folder) comes back at start.
export async function openProject() {
  const path = await window.ide.openProject()
  if (path) await openWorkspace(path)
}

// After the project files changed outside the editor, like by installing a package. Everything is saved first, as the
// server reads the solution from disk again.
export async function reloadWorkspace() {
  if (!workspaceFolder) return
  await saveAll()
  await openWorkspace(workspaceFolder)
}

// After git or another program changed files on disk, with everything of the editor saved before. paths null: it is
// not known which. A few files are read again; more, or a change to a project, opens the solution again.
export async function filesChangedOnDisk(paths: string[] | null) {
  if (paths?.length === 0) return
  const workspace = paths && paths.length <= 300 ? await rereadFromDisk(paths) : null
  if (workspace) renderSidebar(workspace)
  else await reloadWorkspace()
}

async function openWorkspace(folder: string) {
  const dirty = dirtyPaths()
  if (dirty.length && confirm(`${dirty.length} file(s) with unsaved changes. Save them before opening ${folder}?`)) await saveAll()

  setStatus(`Loading ${folder}...`)
  try {
    const workspace = await rpc('openWorkspace', { path: folder })
    closeAll()
    await window.ide.setLastWorkspace(folder)
    workspaceFolder = folder
    document.getElementById('workspace-name')!.textContent = workspace.name
    renderSidebar(workspace)
    setWorkspace(workspace)
    workspaceChanged(workspace)
    void setRepoFolder(workspace.path.replace(/[\\/][^\\/]*$/, ''))
    await restoreTabs(folder)
    scheduleSolutionRefresh(0)
    setStatus(
      workspace.diagnostics.length
        ? `Loaded with ${workspace.diagnostics.length} workspace warning(s), see devtools console`
        : `Loaded ${workspace.name}`
    )
    workspace.diagnostics.forEach((d) => console.warn(d))
  } catch (error) {
    setStatus(String(error))
  }
}

// The tabs and windows per workspace, restored when it is opened again.
export function saveTabs() {
  if (workspaceFolder) localStorage.setItem(`tabs:${workspaceFolder}`, JSON.stringify(saveTabsState()))
}

async function restoreTabs(folder: string) {
  const saved = JSON.parse(localStorage.getItem(`tabs:${folder}`) ?? 'null') as SavedTabs | { open: string[]; active: string | null } | null
  if (!saved) return

  // From before there were groups.
  const state: SavedTabs =
    'open' in saved ? { windows: [{ layout: 1 }], groups: { 1: { tabs: saved.open, active: saved.active } }, current: 1, currentFile: 1 } : saved
  const load = async (path: string) => {
    try {
      const model = await loadDocument(path)
      refreshDocument(path)
      return model
    } catch {
      // Gone since last time.
      return null
    }
  }
  await restoreTabsState(state, load, (id) => previewPage(id) ?? nugetPage(id) ?? gitPage(id))
}
