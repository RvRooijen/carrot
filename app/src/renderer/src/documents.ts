import { editor, getOrCreateModel, monaco } from './editor'
import { rpc } from './rpc'
import { refreshFile, scheduleSolutionRefresh } from './ui/problems'
import { markActive } from './ui/sidebar'
import { activeTab, closeTab, markSaved, showTab } from './ui/tabs'
import { setStatus } from './ui/status'

// The open files: which one is active, and keeping the server's copy of the text in sync with the editor.

let activePath: string | null = null
let onOpened: () => void = () => {}

export function initDocuments(handlers: { onOpened: () => void }) {
  onOpened = handlers.onOpened
}

export function currentPath() {
  return activePath
}

export async function openDocument(path: string, offset?: number) {
  const model = monaco.editor.getModel(monaco.Uri.file(path)) ?? getOrCreateModel(path, await rpc('getDocumentText', { path }))
  if (editor.getModel() !== model) await flushSync()

  showTab(path, model)
  activePath = path
  markActive(path)
  refreshFile(path)
  onOpened()

  if (offset !== undefined) {
    const position = model.getPositionAt(offset)
    editor.setPosition(position)
    editor.revealPositionInCenter(position)
  }
  editor.focus()
}

export function tabClosed() {
  activePath = activeTab()
  onOpened()
}

export function closeActive() {
  if (activePath) closeTab(activePath)
}

export async function saveActive() {
  if (!activePath) return
  await flushSync()
  await rpc('saveDocument', { path: activePath })
  markSaved(activePath)
  setStatus(`Saved ${activePath}`)
}

// Every send goes through flushSync, so the diagnostics always follow the text the server has.
let syncTimer: number | undefined
let syncPending = false

editor.onDidChangeModelContent(() => {
  syncPending = true
  window.clearTimeout(syncTimer)
  syncTimer = window.setTimeout(flushSync, 200)
})

export async function flushSync() {
  window.clearTimeout(syncTimer)
  const path = activePath
  const model = editor.getModel()
  if (!syncPending || !path || !model) return

  syncPending = false
  await rpc('updateDocument', { path, text: model.getValue() })
  refreshFile(path)
  scheduleSolutionRefresh()
}
