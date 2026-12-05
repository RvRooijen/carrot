import { editor, getOrCreateModel, isReadOnly, monaco } from './editor'
import { rpc } from './rpc'
import { refreshColors } from './commands/semanticColors'
import { refreshFile, scheduleSolutionRefresh } from './ui/problems'
import { markActive } from './ui/sidebar'
import { activePage, activeTab, addTab, closeAllTabs, closeTab, dirtyPaths, isOpen, markSaved, showPage, showTab, type Page } from './ui/tabs'
import { setStatus } from './ui/status'

// The open files: which one is active, and keeping the server's copy of the text in sync with the editor.

let activePath: string | null = null
let lastFilePath: string | null = null
let onOpened: () => void = () => {}

export function initDocuments(handlers: { onOpened: () => void }) {
  onOpened = handlers.onOpened
}

export function currentPath() {
  return activePath
}

// Where to put the cursor: an offset from Roslyn, or a line and column from compiler output (both 1-based).
export type Location = number | { line: number; column: number }

// preview: see showTab.
export async function openDocument(path: string, at?: Location, preview?: boolean) {
  const existing = monaco.editor.getModel(monaco.Uri.file(path))
  const model = existing ?? getOrCreateModel(path, await rpc('getDocumentText', { path }))
  if (editor.getModel() !== model) await flushSync()

  // A file opened for the first time gets its colors before it shows, as long as that takes only a moment;
  // one that was open before still has them.
  const colored = refreshColors(path)
  if (!existing) await Promise.race([colored, new Promise((resolve) => setTimeout(resolve, 150))])

  showTab(path, model, preview)
  activePath = path
  lastFilePath = path
  markActive(path)
  refreshFile(path)
  onOpened()

  if (at !== undefined) {
    const position = typeof at === 'number' ? model.getPositionAt(at) : new monaco.Position(at.line, at.column)
    editor.setPosition(position)
    editor.revealPositionInCenter(position)
  }
  editor.focus()
}

// A tab that is not a file, like the canvas or a view. No file is active while it shows.
export async function openPage(id: string, create: () => Page) {
  await flushSync()
  showPage(id, create)
  activePath = null
  markActive(null)
  onOpened()
}

// For another workspace: the tabs close and the models of the old one go, so nothing of it is left.
export function closeAll() {
  window.clearTimeout(syncTimer)
  syncPending = false
  closeAllTabs()
  for (const model of monaco.editor.getModels()) model.dispose()
  activePath = null
  lastFilePath = null
}

// The file you were in before a page, for going back to the code.
export function lastFile() {
  return lastFilePath
}

// Opens a file as a tab without leaving the one you are in.
export async function openInBackground(path: string) {
  const model = monaco.editor.getModel(monaco.Uri.file(path)) ?? getOrCreateModel(path, await rpc('getDocumentText', { path }))
  addTab(path, model)
  onOpened()
}

export function tabClosed(path: string) {
  if (path === lastFilePath) lastFilePath = null
  activePath = activePage() ? null : activeTab()
  onOpened()
}

export function closeActive() {
  const tab = activeTab()
  if (tab) closeTab(tab)
}

export async function saveActive() {
  if (!activePath || isReadOnly(activePath)) return
  await flushSync()
  await rpc('saveDocument', { path: activePath })
  markSaved(activePath)
  setStatus(`Saved ${activePath}`)
}

export async function save(path: string) {
  if (path === activePath) await flushSync()
  // A file without a tab (its model kept from earlier) has no saved state to compare with: just write it.
  if (!isOpen(path)) {
    await rpc('saveDocument', { path })
    return
  }
  if (!dirtyPaths().includes(path)) return
  await rpc('saveDocument', { path })
  markSaved(path)
}

// For a file that was renamed or deleted: its tab and model go; the server already has the new state.
export function forget(path: string) {
  if (isOpen(path)) closeTab(path)
  const model = monaco.editor.getModel(monaco.Uri.file(path))
  if (model) {
    if (editor.getModel() === model) editor.setModel(null)
    model.dispose()
  }
}

// Builds read from disk, so everything changed in the editor is written first.
export async function saveAll() {
  await flushSync()
  for (const path of dirtyPaths()) {
    await rpc('saveDocument', { path })
    markSaved(path)
  }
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
  refreshColors(path)
  scheduleSolutionRefresh()
}
