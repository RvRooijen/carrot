import { flushSync, forget, openInBackground, save } from '../documents'
import { editor, monaco, pathOf } from '../editor'
import { rpc } from '../rpc'
import { renderSidebar } from '../ui/sidebar'
import { setStatus } from '../ui/status'

// What the IDE does for you (Implement, Generate, Create dependency, ///, ...) as commands that can be undone as
// a whole. Monaco keeps an undo stack per file; a command can also change other files and create new ones, so
// Ctrl+Z and Ctrl+Y look here first: when the step being undone in this file is a command's, the whole command
// is undone or redone, in every file it touched. Otherwise Monaco undoes as usual.

interface OtherFile {
  path: string
  before: string
  after: string
  // Open as a tab (changed in its model) or not (changed on disk by the server).
  open: boolean
}

export interface Operation {
  title: string
  // The file it was started in, by Monaco's alternative version id before and after: those come back when
  // that file's own undo and redo pass this step.
  source: { model: monaco.editor.ITextModel; versionBefore: number; versionAfter: number }
  others: OtherFile[]
  created: { path: string; text: string }[]
  // Files it deleted, with their text to bring them back.
  deleted: { path: string; text: string }[]
}

const done: Operation[] = []
const undone: Operation[] = []

// Call right after the source file's edits went in, as one undo step.
export function record(title: string, model: monaco.editor.ITextModel, versionBefore: number): Operation {
  const operation: Operation = { title, source: { model, versionBefore, versionAfter: model.getAlternativeVersionId() }, others: [], created: [], deleted: [] }
  done.push(operation)
  undone.length = 0
  return operation
}

export async function undo() {
  const model = editor.getModel()
  const operation = done.at(-1)
  if (!model || !operation || operation.source.model !== model || model.getAlternativeVersionId() !== operation.source.versionAfter) {
    editor.trigger('keyboard', 'undo', null)
    return
  }

  done.pop()
  editor.trigger('keyboard', 'undo', null)
  for (const file of operation.others) await setText(file, file.after, file.before)
  for (const created of operation.created) {
    forget(created.path)
    renderSidebar(await rpc('deleteFile', { path: created.path }))
  }
  for (const deleted of operation.deleted) renderSidebar(await rpc('createFile', { path: deleted.path, text: deleted.text }))
  await saveTouched(operation)
  undone.push(operation)
  setStatus(`Undid ${operation.title}`)
}

export async function redo() {
  const model = editor.getModel()
  const operation = undone.at(-1)
  if (!model || !operation || operation.source.model !== model || model.getAlternativeVersionId() !== operation.source.versionBefore) {
    editor.trigger('keyboard', 'redo', null)
    return
  }

  undone.pop()
  editor.trigger('keyboard', 'redo', null)
  for (const created of operation.created) {
    renderSidebar(await rpc('createFile', { path: created.path, text: created.text }))
    await openInBackground(created.path)
  }
  for (const file of operation.others) await setText(file, file.before, file.after)
  for (const deleted of operation.deleted) {
    forget(deleted.path)
    renderSidebar(await rpc('deleteFile', { path: deleted.path }))
  }
  await saveTouched(operation)
  done.push(operation)
  setStatus(`Redid ${operation.title}`)
}

// A command that created files is saved as a whole, also when it is undone or redone, so disk never holds
// the new files without the code that uses them, or the other way around.
async function saveTouched(operation: Operation) {
  if (operation.created.length === 0 && operation.deleted.length === 0 && !operation.others.some((f) => !f.open)) return
  const path = pathOf(operation.source.model.uri)
  await flushSync()
  if (path) await save(path)
  for (const file of operation.others) if (file.open) await save(file.path)
}

// Only when the file still is what the command left (or found) there; changed since, it is left alone and the
// status bar says so. A file the command changed through its model is changed back the same way; one it
// changed on disk is changed on disk, and a model the app still holds of it follows.
async function setText(file: OtherFile, expected: string, text: string) {
  const model = monaco.editor.getModel(monaco.Uri.file(file.path))
  const current = file.open && model ? model.getValue() : await rpc('getDocumentText', { path: file.path })
  if (current !== expected) {
    setStatus(`${file.path.split(/[\\/]/).pop()} changed since, left as it is`)
    return
  }

  if (model) model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null)
  await rpc('updateDocument', { path: file.path, text })
  if (!file.open) await rpc('saveDocument', { path: file.path })
}
