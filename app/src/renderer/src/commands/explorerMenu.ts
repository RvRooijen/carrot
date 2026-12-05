import { forget, openDocument, save } from '../documents'
import { rpc } from '../rpc'
import { showContextMenu, type MenuItem } from '../ui/contextMenu'
import { askText } from '../ui/inputDialog'
import { renderSidebar, type ExplorerNode } from '../ui/sidebar'
import { setStatus } from '../ui/status'
import { isOpen } from '../ui/tabs'
import { buildPath, isRunnable, runProject } from './buildRun'
import { createView } from './codeActions'
import { openView } from '../pages'

// Right click in the solution explorer.
export async function showExplorerMenu(node: ExplorerNode, x: number, y: number) {
  const common: MenuItem[] = [{ label: 'Show in Explorer', run: () => window.ide.showInFolder(node.path) }]

  const items: MenuItem[] =
    node.kind === 'file'
      ? [
          { label: 'Open', run: () => openDocument(node.path) },
          ...(await viewItems(node.path)),
          'separator',
          ...common,
          'separator',
          { label: 'Rename...', run: () => rename(node) },
          { label: 'Delete', run: () => remove(node) }
        ]
      : node.kind === 'project'
        ? [
            { label: 'Build', run: () => buildPath(node.path, node.name) },
            { label: 'Run', run: () => runProject(node.path), disabled: !isRunnable(node.path) },
            'separator',
            ...common
          ]
        : node.kind === 'solution'
          ? [{ label: 'Build', run: () => buildPath(node.path, node.name) }, 'separator', ...common]
          : common

  showContextMenu(x, y, items)
}

// Per class in the file: open its view in a tab, or let Claude make one.
async function viewItems(path: string): Promise<MenuItem[]> {
  if (!path.toLowerCase().endsWith('.cs')) return []
  const classes = await rpc('getFileClasses', { path }).catch(() => [])
  if (!classes.length) return []

  const withView = classes.filter((c) => c.hasView)
  return [
    'separator',
    { label: 'Open view', items: withView.map((c) => ({ label: c.name, run: () => openView(c.type) })) },
    {
      label: 'Create view',
      items: classes.map((c) => ({
        label: c.hasView ? `${c.name} (recreate)` : c.name,
        run: async () => {
          await openDocument(path, c.offset)
          await createView(path, c.offset, c.name)
        }
      }))
    }
  ]
}

async function rename(node: ExplorerNode) {
  const dot = node.name.lastIndexOf('.')
  const newName = await askText(`Rename ${node.name}`, node.name, [0, dot > 0 ? dot : node.name.length])
  if (!newName || newName === node.name) return

  const wasOpen = isOpen(node.path)
  try {
    // Unsaved edits go to disk first, so the renamed file has them.
    if (wasOpen) await save(node.path)
    const { newPath, workspace } = await rpc('renameFile', { path: node.path, newName })
    renderSidebar(workspace)
    if (wasOpen) {
      forget(node.path)
      await openDocument(newPath)
    }
    setStatus(`Renamed to ${newName}`)
  } catch (error) {
    setStatus(String(error))
  }
}

async function remove(node: ExplorerNode) {
  if (!confirm(`Delete ${node.name}?`)) return

  try {
    const workspace = await rpc('deleteFile', { path: node.path })
    forget(node.path)
    renderSidebar(workspace)
    setStatus(`Deleted ${node.name}`)
  } catch (error) {
    setStatus(String(error))
  }
}
