import { editor as activeEditor, monaco, onEditor } from '../editor'

// Renaming in place right after the IDE wrote names in several spots, like a live template: each group (the
// method Extract method made and its call, then each of its parameters and their uses) is outlined; typing in
// one spot of a group changes the whole group through Monaco's linked editing. Tab goes to the next group,
// Shift+Tab back; after the last one, or with Enter or Esc, or by moving the cursor away, it is done.

type Editor = monaco.editor.IStandaloneCodeEditor

interface Session {
  editor: Editor
  model: monaco.editor.ITextModel
  groups: monaco.editor.IEditorDecorationsCollection[]
  current: number
}

let session: Session | null = null
let registered = false
const active = new WeakMap<Editor, monaco.editor.IContextKey<boolean>>()

// Each group is a list of offsets of the same name in the model.
export function startLinkedRename(model: monaco.editor.ITextModel, groups: number[][]) {
  register()
  end()
  const editor = activeEditor

  const collections = groups
    .filter((offsets) => offsets.length > 0)
    .map((offsets) =>
      editor.createDecorationsCollection(
        offsets.map((offset) => {
          const start = model.getPositionAt(offset)
          const word = model.getWordAtPosition(model.getPositionAt(offset + 1))
          const range = new monaco.Range(start.lineNumber, start.column, start.lineNumber, start.column + (word?.word.length ?? 0))
          return { range, options: { className: 'linked-name', stickiness: monaco.editor.TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges } }
        })
      )
    )
  if (collections.length === 0) return

  session = { editor, model, groups: collections, current: 0 }
  active.get(editor)?.set(true)
  select(0)
}

function select(index: number) {
  if (!session) return
  const range = session.groups[index].getRanges()[0]
  if (!range) return end()
  const { editor } = session
  session.current = index
  editor.setSelection(range)
  editor.revealRangeInCenterIfOutsideViewport(range)
  editor.focus()
}

function move(step: 1 | -1) {
  if (!session) return
  const next = session.current + step
  if (next >= session.groups.length) return end()
  select(Math.max(0, next))
}

function end() {
  if (!session) return
  const { editor, groups } = session
  session = null
  for (const group of groups) group.clear()
  active.get(editor)?.set(false)
}

function groupAt(model: monaco.editor.ITextModel, position: monaco.Position) {
  if (!session || session.model !== model) return null
  return session.groups.map((g) => g.getRanges()).find((ranges) => ranges.some((r) => r.containsPosition(position))) ?? null
}

function register() {
  if (registered) return
  registered = true

  onEditor(addKeys)
  monaco.languages.registerLinkedEditingRangeProvider('csharp', {
    provideLinkedEditingRanges(model, position) {
      const ranges = groupAt(model, position)
      return ranges ? { ranges, wordPattern: /[A-Za-z_][A-Za-z0-9_]*/ } : null
    }
  })
}

function addKeys(editor: Editor) {
  active.set(editor, editor.createContextKey('ideLinkedRename', false))

  // With the completion list open, Enter, Tab and Esc are the list's: accepting a suggested name keeps going.
  const when = 'ideLinkedRename && !suggestWidgetVisible'
  editor.addCommand(monaco.KeyCode.Tab, () => move(1), when)
  editor.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.Tab, () => move(-1), when)
  editor.addCommand(monaco.KeyCode.Enter, end, when)
  editor.addCommand(monaco.KeyCode.Escape, end, when)
  editor.onDidChangeCursorPosition((e) => {
    const model = editor.getModel()
    if (session?.editor === editor && (!model || !groupAt(model, e.position))) end()
  })
  editor.onDidChangeModel(() => {
    if (session?.editor === editor) end()
  })
}
