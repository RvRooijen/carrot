import { setWorkspace } from './commands/buildRun'
import { setCanvasWorkspace } from './canvas/canvas'
import { closeAll, openDocument, saveAll } from './documents'
import { rpc } from './rpc'
import { scheduleSolutionRefresh } from './ui/problems'
import { renderSidebar } from './ui/sidebar'
import { setStatus } from './ui/status'
import { activeTab, dirtyPaths, openPaths } from './ui/tabs'
import { isPage, openPageById } from './pages'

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
    setCanvasWorkspace(workspace)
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

// Open tabs per workspace, restored when it is opened again.
export function saveTabs() {
  if (workspaceFolder) localStorage.setItem(`tabs:${workspaceFolder}`, JSON.stringify({ open: openPaths(), active: activeTab() }))
}

async function restoreTabs(folder: string) {
  const saved = JSON.parse(localStorage.getItem(`tabs:${folder}`) ?? 'null') as { open: string[]; active: string | null } | null
  if (!saved) return

  const open = (path: string) => (isPage(path) ? openPageById(path) : openDocument(path))
  for (const path of saved.open) {
    try {
      await open(path)
    } catch {
      // Gone since last time.
    }
  }
  if (saved.active && openPaths().includes(saved.active)) await open(saved.active)
}
