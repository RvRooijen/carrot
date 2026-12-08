import { allEditors, editor, getOrCreateModel, isReadOnly, monaco, onEditor, pathOf } from './editor'
import { rpc } from './rpc'
import { refreshColors } from './commands/semanticColors'
import { refreshFile, scheduleSolutionRefresh } from './ui/problems'
import { activeFile, addTab, closeAllTabs, closeTab, dirtyPaths, forgetSaved, isOpen, markSaved, showPage, showTab } from './ui/tabs'
import { setStatus } from './ui/status'

// The open files: which one is active, and keeping the server's copy of the text in sync with the editor.

// The file you are in; null while a page is in front of it.
export function currentPath() {
  return activeFile()
}

// Where to put the cursor: an offset from Roslyn, or a line and column from compiler output (both 1-based).
export type Location = number | { line: number; column: number }

// preview: see showTab.
export async function openDocument(path: string, at?: Location, preview?: boolean) {
  const isLoaded = monaco.editor.getModel(monaco.Uri.file(path)) !== null
  const model = await loadDocument(path)
  if (editor.getModel() !== model) await flushSync()

  // A file opened for the first time gets its colors before it shows, as long as that takes only a moment;
  // one that was open before still has them.
  const colored = refreshColors(path)
  if (!isLoaded) await Promise.race([colored, new Promise((resolve) => setTimeout(resolve, 150))])

  showTab(path, model, preview)
  refreshFile(path)

  if (at !== undefined) {
    const position = typeof at === 'number' ? model.getPositionAt(at) : new monaco.Position(at.line, at.column)
    editor.setPosition(position)
    editor.revealPositionInCenter(position)
  }
  editor.focus()
}

export async function loadDocument(path: string) {
  return monaco.editor.getModel(monaco.Uri.file(path)) ?? getOrCreateModel(path, await rpc('getDocumentText', { path }))
}

// What a file that shows without being opened by the person still needs, like after a restart.
export function refreshDocument(path: string) {
  refreshColors(path)
  refreshFile(path)
}

// A tab that is not a file.
export async function openPage(id: string) {
  await flushSync()
  showPage(id)
}

// For another workspace: the tabs close and the models of the old one go, so nothing of it is left.
export function closeAll() {
  window.clearTimeout(syncTimer)
  pending = null
  closeAllTabs()
  for (const model of monaco.editor.getModels()) model.dispose()
}

// Opens a file as a tab without leaving the one you are in.
export async function openInBackground(path: string) {
  addTab(path, await loadDocument(path))
}

export async function saveActive() {
  const path = currentPath()
  if (!path || isReadOnly(path)) return
  await flushSync()
  await rpc('saveDocument', { path })
  markSaved(path)
  saved()
  setStatus(`Saved ${path}`)
}

export async function save(path: string) {
  await flushSync()
  // A file without a tab (its model kept from earlier) has no saved state to compare with: just write it.
  if (!isOpen(path)) {
    await rpc('saveDocument', { path })
    return
  }
  if (!dirtyPaths().includes(path)) return
  await rpc('saveDocument', { path })
  markSaved(path)
  saved()
}

// For a file that was renamed or deleted: its tab and model go; the server already has the new state.
export function forget(path: string) {
  if (isOpen(path)) closeTab(path)
  const model = monaco.editor.getModel(monaco.Uri.file(path))
  if (model) {
    for (const each of allEditors()) if (each.getModel() === model) each.setModel(null)
    model.dispose()
  }
  forgetSaved(path)
}

// After files changed on disk outside the editor, like by git: the server and the open files get the text as it is
// there now. Everything was saved before, so nothing of the editor is lost. Null when the solution has to be opened
// again instead; otherwise the explorer's view.
export async function rereadFromDisk(paths: string[]) {
  window.clearTimeout(syncTimer)
  pending = null
  const result = await rpc('rereadDocuments', { paths })
  if (result.reload) return null

  for (const path of paths) {
    const model = monaco.editor.getModel(monaco.Uri.file(path))
    if (!model) continue
    try {
      const text = await rpc('getDocumentText', { path })
      if (model.getValue() !== text) model.setValue(text)
      markSaved(path)
      refreshFile(path)
      refreshColors(path)
    } catch {
      // It is gone.
      forget(path)
    }
  }
  scheduleSolutionRefresh()
  return result.workspace
}

// Writes a file that the app made the text of itself, like a conflict that was solved, also when it is open.
export async function writeDocument(path: string, text: string) {
  await flushSync()
  const model = monaco.editor.getModel(monaco.Uri.file(path))
  if (model && model.getValue() !== text) model.setValue(text)
  window.clearTimeout(syncTimer)
  pending = null
  await rpc('updateDocument', { path, text })
  await rpc('saveDocument', { path })
  markSaved(path)
  refreshFile(path)
  refreshColors(path)
  scheduleSolutionRefresh()
}

const savedListeners = new Set<() => void>()

// After one or more files were written.
export function onSaved(listener: () => void) {
  savedListeners.add(listener)
}

function saved() {
  for (const listener of savedListeners) listener()
}

// Builds read from disk, so everything changed in the editor is written first.
export async function saveAll() {
  await flushSync()
  const dirty = dirtyPaths()
  for (const path of dirty) {
    await rpc('saveDocument', { path })
    markSaved(path)
  }
  if (dirty.length) saved()
}

// Every send goes through flushSync, so the diagnostics always follow the text the server has.
let syncTimer: number | undefined
let pending: { path: string; model: monaco.editor.ITextModel } | null = null

onEditor((source) =>
  source.onDidChangeModelContent(() => {
    const model = source.getModel()
    const path = model && pathOf(model.uri)
    // A file that is in two editors changes in both; only the one you type in counts.
    if (source !== editor || !path) return

    if (pending && pending.model !== model) flushSync()
    pending = { path, model }
    window.clearTimeout(syncTimer)
    syncTimer = window.setTimeout(flushSync, 200)
  })
)

export async function flushSync() {
  window.clearTimeout(syncTimer)
  if (!pending || pending.model.isDisposed()) return

  const { path, model } = pending
  pending = null
  await rpc('updateDocument', { path, text: model.getValue() })
  refreshFile(path)
  refreshColors(path)
  scheduleSolutionRefresh()
}
