import { setWorkspace } from './commands/buildRun'
import { setCanvasWorkspace } from './canvas/canvas'
import { currentPath, openDocument } from './documents'
import { rpc } from './rpc'
import { scheduleSolutionRefresh } from './ui/problems'
import { renderSidebar } from './ui/sidebar'
import { setStatus } from './ui/status'
import { openPaths } from './ui/tabs'

let workspaceFolder: string | null = null

export async function openLastWorkspace() {
  const folder = await window.ide.getLastWorkspace()
  if (folder) await openWorkspace(folder)
}

export async function openFolder() {
  const folder = await window.ide.openFolder()
  if (folder) await openWorkspace(folder)
}

async function openWorkspace(folder: string) {
  setStatus(`Loading ${folder}...`)
  try {
    const workspace = await rpc('openWorkspace', { path: folder })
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
  if (workspaceFolder) localStorage.setItem(`tabs:${workspaceFolder}`, JSON.stringify({ open: openPaths(), active: currentPath() }))
}

async function restoreTabs(folder: string) {
  const saved = JSON.parse(localStorage.getItem(`tabs:${folder}`) ?? 'null') as { open: string[]; active: string | null } | null
  if (!saved) return

  for (const path of saved.open) {
    try {
      await openDocument(path)
    } catch {
      // Gone since last time.
    }
  }
  if (saved.active && openPaths().includes(saved.active)) await openDocument(saved.active)
}
