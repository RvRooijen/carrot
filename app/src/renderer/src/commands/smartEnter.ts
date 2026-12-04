import { editor, monaco } from '../editor'

// Enter on an empty line indents the new line the way the code around it is indented, instead of starting at the
// margin: like the line below it, or one level deeper after an opening brace.
export function registerSmartEnter() {
  editor.addAction({
    id: 'ide.smartEnter',
    label: 'Enter with indentation from the surrounding code',
    keybindings: [monaco.KeyCode.Enter],
    precondition: 'editorTextFocus && !editorReadonly && !suggestWidgetVisible && !parameterHintsVisible && !inSnippetMode',
    run: () => {
      const model = editor.getModel()
      const selections = editor.getSelections()
      const position = editor.getPosition()
      if (!model || !position || !selections || selections.length !== 1 || !selections[0].isEmpty()
        || model.getLineContent(position.lineNumber).trim() !== '') {
        editor.trigger('keyboard', 'type', { text: '\n' })
        return
      }

      const line = position.lineNumber
      const indent = indentFor(model, line)
      editor.executeEdits('ide.smartEnter', [
        { range: new monaco.Range(line, 1, line, model.getLineMaxColumn(line)), text: model.getEOL() + indent }
      ])
      editor.setPosition({ lineNumber: line + 1, column: indent.length + 1 })
      editor.revealPosition(editor.getPosition()!)
    }
  })
}

function indentFor(model: monaco.editor.ITextModel, line: number) {
  const options = model.getOptions()
  const unit = options.insertSpaces ? ' '.repeat(options.indentSize) : '\t'
  const below = nonEmpty(model, line, 1)
  const above = nonEmpty(model, line, -1)
  const indentOf = (text: string) => text.match(/^\s*/)![0]

  if (below && !below.trim().startsWith('}')) return indentOf(below)
  if (above?.trimEnd().endsWith('{')) return indentOf(above) + unit
  if (below) return indentOf(below) + unit
  return above ? indentOf(above) : ''
}

// The nearest line in that direction with something on it.
function nonEmpty(model: monaco.editor.ITextModel, from: number, step: 1 | -1) {
  for (let line = from + step; line >= 1 && line <= model.getLineCount(); line += step) {
    const text = model.getLineContent(line)
    if (text.trim() !== '') return text
  }
  return null
}
