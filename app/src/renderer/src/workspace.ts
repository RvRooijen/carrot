import { setWorkspace } from './commands/buildRun'
import { closeAll, openDocument, saveAll } from './documents'
import { rpc } from './rpc'
import { scheduleSolutionRefresh } from './ui/problems'
import { isPreview, openPreview } from './ui/previewTab'
import { renderSidebar } from './ui/sidebar'
import { setStatus } from './ui/status'
import { activeTab, dirtyPaths, lastActiveFile, openPaths } from './ui/tabs'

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
  if (workspaceFolder) localStorage.setItem(`tabs:${workspaceFolder}`, JSON.stringify({ open: openPaths(), active: activeTab(), file: lastActiveFile() }))
}

async function restoreTabs(folder: string) {
  const saved = JSON.parse(localStorage.getItem(`tabs:${folder}`) ?? 'null') as {
    open: string[]
    active: string | null
    // The file in the editor, when the active tab is not a file.
    file?: string | null
  } | null
  if (!saved) return

  for (const path of saved.open) {
    try {
      await openDocument(path)
    } catch {
      // Gone since last time.
    }
  }
  const file = saved.file ?? saved.active
  if (file && openPaths().includes(file)) await openDocument(file)
  if (saved.active && isPreview(saved.active)) await openPreview()
}
