import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'
import type { TextEdit } from '../../shared/protocol'

self.MonacoEnvironment = {
  getWorker: () => new EditorWorker()
}

// Every Monaco editor in the app uses these, so its scrollbars look like the rest (see the variables in style.css).
const css = getComputedStyle(document.documentElement)
const variable = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback
const scrollbarSize = parseInt(variable('--scrollbar-size', '10px'))

monaco.editor.defineTheme('ide-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'scrollbar.shadow': '#00000000',
    'scrollbarSlider.background': variable('--scrollbar-thumb', '#ffffff26'),
    'scrollbarSlider.hoverBackground': variable('--scrollbar-thumb-hover', '#ffffff40'),
    'scrollbarSlider.activeBackground': variable('--scrollbar-thumb-active', '#ffffff55')
  }
})

export const editorDefaults: monaco.editor.IStandaloneEditorConstructionOptions = {
  theme: 'ide-dark',
  automaticLayout: true,
  minimap: { enabled: false },
  scrollbar: { verticalScrollbarSize: scrollbarSize, horizontalScrollbarSize: scrollbarSize, useShadows: false }
}

export const editor = monaco.editor.create(document.getElementById('editor')!, {
  ...editorDefaults,
  fontFamily: 'JetBrains Mono, Consolas, monospace',
  fontSize: 14
})

// The path as the server knows it, per model: Uri.fsPath would lowercase the drive letter.
const paths = new Map<string, string>()

export function getOrCreateModel(path: string, text: string) {
  const uri = monaco.Uri.file(path)
  paths.set(uri.toString(), path)
  return monaco.editor.getModel(uri) ?? monaco.editor.createModel(text, languageFor(path), uri)
}

export function pathOf(uri: monaco.Uri) {
  return paths.get(uri.toString()) ?? null
}

const xmlExtensions = ['.csproj', '.props', '.targets', '.slnx', '.config', '.resx', '.xaml']

function languageFor(path: string) {
  const lower = path.toLowerCase()
  if (xmlExtensions.some((e) => lower.endsWith(e))) return 'xml'

  const extension = lower.slice(lower.lastIndexOf('.'))
  return monaco.languages.getLanguages().find((l) => l.extensions?.includes(extension))?.id ?? 'plaintext'
}

export function currentOffset() {
  const model = editor.getModel()
  const position = editor.getPosition()
  if (!model || !position) return null
  return model.getOffsetAt(position)
}

// Screen coordinates just below the cursor, for anchoring popups.
export function cursorScreenPosition() {
  const position = editor.getPosition()
  const visible = position && editor.getScrolledVisiblePosition(position)
  const bounds = editor.getDomNode()!.getBoundingClientRect()
  if (!visible) return { x: bounds.left, y: bounds.top }
  return { x: bounds.left + visible.left, y: bounds.top + visible.top + visible.height }
}

export function applyEdits(edits: TextEdit[]) {
  const model = editor.getModel()
  if (!model || edits.length === 0) return

  editor.pushUndoStop()
  editor.executeEdits(
    'ide',
    edits.map((edit) => {
      const start = model.getPositionAt(edit.start)
      const end = model.getPositionAt(edit.start + edit.length)
      return {
        range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column),
        text: edit.newText
      }
    })
  )
  editor.pushUndoStop()
}

export { monaco }
