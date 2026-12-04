import { forget, openInBackground } from '../documents'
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
}

const done: Operation[] = []
const undone: Operation[] = []

// Call right after the source file's edits went in, as one undo step.
export function record(title: string, model: monaco.editor.ITextModel, versionBefore: number): Operation {
  const operation: Operation = { title, source: { model, versionBefore, versionAfter: model.getAlternativeVersionId() }, others: [], created: [] }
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
  done.push(operation)
  setStatus(`Redid ${operation.title}`)
}

// Only when the file still is what the command left (or found) there; changed since, it is left alone.
async function setText(file: OtherFile, expected: string, text: string) {
  const model = monaco.editor.getModel(monaco.Uri.file(file.path))
  if (model && pathOf(model.uri)) {
    if (model.getValue() !== expected) return
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null)
    await rpc('updateDocument', { path: file.path, text })
    return
  }

  const current = await rpc('getDocumentText', { path: file.path })
  if (current !== expected) return
  await rpc('updateDocument', { path: file.path, text })
  await rpc('saveDocument', { path: file.path })
}
