import { editor, monaco } from '../editor'
import { rpc } from '../rpc'
import { watchProgress } from '../ui/progress'

// Claude working in the background on something in the code (Propose integration): what it is doing right now
// shows as a line of its own inside the scope it works on (right under the type's opening brace), in its own
// color, while you keep working. It is not text in the file. Esc in the editor cancels it. A view zone belongs
// to the editor, not the file, so it is put back when you come back to that file.

let running: monaco.editor.IContextKey<boolean> | null = null
let cancelCurrent: () => void = () => rpc('cancelIntegration', {})

// progress: the id of the server's progress for this work; cancel: what Esc does.
export async function withThoughtLine<T>(
  path: string,
  lineNumber: number,
  start: string,
  work: () => Promise<T>,
  options: { progress?: string; cancel?: () => void } = {}
): Promise<T> {
  register()
  cancelCurrent = options.cancel ?? (() => rpc('cancelIntegration', {}))
  const model = monaco.editor.getModel(monaco.Uri.file(path))

  const node = document.createElement('div')
  node.className = 'claude-thought-line'
  const text = document.createElement('span')
  node.append(text)
  const hint = document.createElement('span')
  hint.className = 'hint'
  hint.textContent = 'Esc cancels'
  node.append(hint)

  // Tracks the line as you type above it.
  const anchor = model?.deltaDecorations([], [{ range: new monaco.Range(lineNumber, 1, lineNumber, 1), options: {} }])[0]
  let zoneId: string | null = null

  const place = () => {
    editor.changeViewZones((zones) => {
      if (zoneId) zones.removeZone(zoneId)
      zoneId = null
      if (!model || editor.getModel() !== model || !anchor) return
      const declaration = model.getDecorationRange(anchor)?.startLineNumber ?? lineNumber
      const brace = openingBrace(model, declaration)
      const body = Math.min(brace + 1, model.getLineCount())
      const tabSize = model.getOptions().tabSize
      const width = (line: number) =>
        [.../^\s*/.exec(model.getLineContent(line))![0]].reduce((n, c) => (c === '\t' ? n + tabSize - (n % tabSize) : n + 1), 0)
      const indent = model.getLineContent(body).trim() ? width(body) : width(brace) + tabSize
      const font = editor.getOption(monaco.editor.EditorOption.fontInfo)
      node.style.paddingLeft = `${indent * font.spaceWidth}px`
      node.style.fontFamily = font.fontFamily
      node.style.fontSize = `${font.fontSize}px`
      node.style.lineHeight = `${font.lineHeight}px`
      zoneId = zones.addZone({ afterLineNumber: brace, heightInLines: 1, domNode: node })
    })
  }

  text.textContent = `✦ ${start}`
  place()
  const onModel = editor.onDidChangeModel(place)
  running!.set(true)
  const unwatch = watchProgress(options.progress ?? 'integration', (label) => {
    if (label) text.textContent = `✦ ${label}`
  })
  try {
    return await work()
  } finally {
    unwatch()
    onModel.dispose()
    running!.set(false)
    editor.changeViewZones((zones) => zoneId && zones.removeZone(zoneId))
    if (model && !model.isDisposed() && anchor) model.deltaDecorations([anchor], [])
  }
}

// The line with the `{` that opens the scope, from the declaration on; the declaration itself without one.
function openingBrace(model: monaco.editor.ITextModel, from: number) {
  for (let line = from; line <= Math.min(from + 10, model.getLineCount()); line++) {
    const text = model.getLineContent(line)
    if (text.includes('{')) return line
    if (text.trimEnd().endsWith(';')) return line
  }
  return from
}

function register() {
  if (running) return
  running = editor.createContextKey('ideClaudeWorking', false)
  editor.addCommand(
    monaco.KeyCode.Escape,
    () => cancelCurrent(),
    'ideClaudeWorking && !suggestWidgetVisible && !findWidgetVisible && !parameterHintsVisible && !inSnippetMode && !ideLinkedRename && !editorHasMultipleSelections'
  )
}
