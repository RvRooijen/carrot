import { currentPath, flushSync } from '../documents'
import { editor, isReadOnly, monaco, onEditor } from '../editor'
import { rpc } from '../rpc'
import { record } from './operations'

// Things typed that expand into code worked out by Roslyn, like `///` above a member. Each trigger here only
// recognizes its typing; the server decides whether it applies at that spot and what it becomes.
interface TypingTrigger {
  id: string
  // The text of the line up to the cursor and after it, right after a character was typed.
  matches: (before: string, after: string) => boolean
}

const triggers: TypingTrigger[] = [{ id: 'doc-comment', matches: (before, after) => before.trim() === '///' && after.trim() === '' }]

export function registerTypingTriggers() {
  onEditor(watch)
}

function watch(source: monaco.editor.IStandaloneCodeEditor) {
  source.onDidChangeModelContent((e) => {
    // The same file can be in another editor too.
    if (source !== editor) return
    if (e.isUndoing || e.isRedoing || e.changes.length !== 1 || e.changes[0].text.length !== 1) return

    const model = editor.getModel()
    const position = editor.getPosition()
    const path = currentPath()
    if (!model || !position || !path || isReadOnly(path)) return

    const line = model.getLineContent(position.lineNumber)
    const before = line.slice(0, position.column - 1)
    const after = line.slice(position.column - 1)
    const trigger = triggers.find((t) => t.matches(before, after))
    if (trigger) expand(source, model, path, trigger.id)
  })
}

async function expand(editor: monaco.editor.IStandaloneCodeEditor, model: monaco.editor.ITextModel, path: string, trigger: string) {
  await flushSync()
  const version = model.getVersionId()
  const offset = model.getOffsetAt(editor.getPosition()!)
  const result = await rpc('expandTrigger', { path, offset, trigger })

  // Typing on in the meantime means the moment has passed.
  if (result.cursor < 0 || editor.getModel() !== model || model.getVersionId() !== version) return

  const alternativeBefore = model.getAlternativeVersionId()
  editor.pushUndoStop()
  editor.executeEdits(
    'ide.trigger',
    result.edits.map((edit) => {
      const start = model.getPositionAt(edit.start)
      const end = model.getPositionAt(edit.start + edit.length)
      return { range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column), text: edit.newText }
    })
  )
  editor.pushUndoStop()
  editor.setPosition(model.getPositionAt(result.cursor))
  record(trigger, model, alternativeBefore)
}
