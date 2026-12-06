import { currentPath, flushSync, forget, openDocument, openInBackground, save } from '../documents'
import { editor, monaco, pathOf } from '../editor'
import { rpc } from '../rpc'
import { confirmModal } from '../ui/confirmDialog'
import { renderSidebar } from '../ui/sidebar'
import { setStatus } from '../ui/status'

// What the IDE does for you (refactorings, Implement, Generate, ///, ...) as commands that can be undone as a
// whole, like Rider's global actions. Monaco keeps an undo stack per file; a command is a step in the stack of
// every file it touched. So Ctrl+Z in any of those files, when the command is the last thing that happened
// there, undoes it in all of them, after asking when it touched more than one. When another of them changed
// since, it is not undone at all, so it never ends up half undone. Otherwise Monaco undoes as usual. Redo the same.

interface OtherFile {
  path: string
  before: string
  after: string
  // Open as a tab (changed in its model) or not (changed on disk by the server).
  open: boolean
  // The model it was changed in, with Monaco's alternative version ids around the change: when the model is
  // still there at one of those, its own undo or redo takes the step.
  model?: monaco.editor.ITextModel
  versions?: { before: number; after: number }
}

export interface Operation {
  title: string
  // The file it was started in, by Monaco's alternative version id before and after: those come back when
  // that file's own undo and redo pass this step. The same when the command did not change that file.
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

type Side = 'before' | 'after'

const sourcePath = (operation: Operation) => pathOf(operation.source.model.uri)
const sourceChanged = (operation: Operation) => operation.source.versionBefore !== operation.source.versionAfter
const name = (path: string) => path.split(/[\\/]/).pop()!

// The file it started in counts when the command changed it; a type renamed along with its file deletes it instead.
function touchedPaths(operation: Operation) {
  return new Set([
    ...(sourceChanged(operation) ? [sourcePath(operation)!] : []),
    ...[...operation.others, ...operation.created, ...operation.deleted].map((f) => f.path)
  ])
}

// Whether a file is as the command left it ('after') or found it ('before').
async function fileIsAt(operation: Operation, path: string, side: Side) {
  const deleted = operation.deleted.find((f) => f.path === path)
  if (deleted) return side === 'before' && (await textOf(path, true)) === deleted.text
  const source = operation.source
  if (sourcePath(operation) === path) {
    return !source.model.isDisposed() && source.model.getAlternativeVersionId() === (side === 'after' ? source.versionAfter : source.versionBefore)
  }
  const other = operation.others.find((f) => f.path === path)
  if (other) return (await textOf(other.path, other.open)) === other[side]
  const created = operation.created.find((f) => f.path === path)
  if (created) return side === 'after' && (await textOf(created.path, true)) === created.text
  return false
}

async function textOf(path: string, preferModel: boolean) {
  const model = monaco.editor.getModel(monaco.Uri.file(path))
  return preferModel && model ? model.getValue() : rpc('getDocumentText', { path }).catch(() => null)
}

// The files, other than the one you are in, that changed since; the command can only go back or forward whole.
async function changedSince(operation: Operation, side: Side, current: string) {
  const paths = new Set([
    ...(sourceChanged(operation) ? [sourcePath(operation)] : []),
    ...operation.others.map((f) => f.path),
    ...(side === 'after' ? operation.created : operation.deleted).map((f) => f.path)
  ])
  const changed: string[] = []
  for (const path of paths) {
    if (path && path !== current && !(await fileIsAt(operation, path, side))) changed.push(path)
  }
  return changed
}

// The last command that touched this file, when nothing else happened in the file after it.
async function stepOf(stack: Operation[], path: string | null, side: Side) {
  if (!path) return null
  const operation = [...stack].reverse().find((o) => touchedPaths(o).has(path))
  return operation && (await fileIsAt(operation, path, side)) ? operation : null
}

async function canGo(operation: Operation, side: Side, path: string, verb: 'Undo' | 'Redo') {
  const changed = await changedSince(operation, side, path)
  if (changed.length) {
    setStatus(`Cannot ${verb.toLowerCase()} ${operation.title}: ${changed.map(name).join(', ')} changed since`)
    return false
  }
  const count = touchedPaths(operation).size
  if (count <= 1) return true
  const ok = await confirmModal(`${verb} ${operation.title}?`, `This changes ${count} files.`, verb)
  editor.focus()
  return ok
}

export async function undo() {
  const path = currentPath()
  const operation = await stepOf(done, path, 'after')
  if (!path || !operation) {
    editor.trigger('keyboard', 'undo', null)
    return
  }
  if (!(await canGo(operation, 'after', path, 'Undo'))) return

  done.splice(done.indexOf(operation), 1)
  if (sourceChanged(operation)) await step(operation.source.model, 'undo')
  for (const file of operation.others) await setText(file, 'after', 'before')
  for (const created of operation.created) {
    forget(created.path)
    renderSidebar(await rpc('deleteFile', { path: created.path }))
  }
  for (const deleted of operation.deleted) renderSidebar(await rpc('createFile', { path: deleted.path, text: deleted.text }))
  await saveTouched(operation)
  undone.push(operation)
  setStatus(`Undid ${operation.title}`)

  // Undone from a file it created, which is gone now: back where it started.
  const source = sourcePath(operation)
  if (operation.created.some((f) => f.path === path) && source) await openDocument(source)
}

export async function redo() {
  const path = currentPath()
  const operation = await stepOf(undone, path, 'before')
  if (!path || !operation) {
    editor.trigger('keyboard', 'redo', null)
    return
  }
  if (!(await canGo(operation, 'before', path, 'Redo'))) return

  undone.splice(undone.indexOf(operation), 1)
  for (const created of operation.created) {
    renderSidebar(await rpc('createFile', { path: created.path, text: created.text }))
    await openInBackground(created.path)
  }
  if (sourceChanged(operation)) await step(operation.source.model, 'redo')
  for (const file of operation.others) await setText(file, 'before', 'after')
  for (const deleted of operation.deleted) {
    forget(deleted.path)
    renderSidebar(await rpc('deleteFile', { path: deleted.path }))
  }
  await saveTouched(operation)
  done.push(operation)
  setStatus(`Redid ${operation.title}`)

  // Redone from a file it deletes, like a type renamed along with its file: on in the new one.
  if (operation.deleted.some((f) => f.path === path) && operation.created.length === 1) await openDocument(operation.created[0].path)
}

// In the editor when the file is in front, so the cursor goes along. Only the editor's own model reaches the
// server by itself (documents.ts), so another one is sent along.
async function step(model: monaco.editor.ITextModel, direction: 'undo' | 'redo') {
  if (editor.getModel() === model) {
    editor.trigger('keyboard', direction, null)
    return
  }
  await model[direction]()
  const path = pathOf(model.uri)
  if (path) await rpc('updateDocument', { path, text: model.getValue() })
}

// A command that created files is saved as a whole, also when it is undone or redone, so disk never holds
// the new files without the code that uses them, or the other way around.
async function saveTouched(operation: Operation) {
  if (operation.created.length === 0 && operation.deleted.length === 0 && !operation.others.some((f) => !f.open)) return
  const path = sourcePath(operation)
  await flushSync()
  if (path && !operation.source.model.isDisposed()) await save(path)
  for (const file of operation.others) if (file.open) await save(file.path)
}

// Through the model's own undo or redo when it is still the model the command changed, at that step; otherwise
// the whole text. One changed on disk is changed on disk, and a model the app still holds of it follows.
async function setText(file: OtherFile, from: Side, to: Side) {
  const model = monaco.editor.getModel(monaco.Uri.file(file.path))
  if (model && model === file.model && !model.isDisposed() && file.versions && model.getAlternativeVersionId() === file.versions[from]) {
    await step(model, to === 'before' ? 'undo' : 'redo')
  } else if (model) {
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text: file[to] }], () => null)
  }
  await rpc('updateDocument', { path: file.path, text: file[to] })
  if (!file.open) await rpc('saveDocument', { path: file.path })
}
