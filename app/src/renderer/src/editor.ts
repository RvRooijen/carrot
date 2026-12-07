import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'
import CssWorker from 'monaco-editor/language/css/css.worker?worker'
import HtmlWorker from 'monaco-editor/language/html/html.worker?worker'
import JsonWorker from 'monaco-editor/language/json/json.worker?worker'
import { onSettingsChanged, settings, themeValue } from './settings'
import type { TextEdit } from '../../shared/protocol'

self.MonacoEnvironment = {
  // label: the language, or something else for the editor itself.
  getWorker: (_, label) => {
    if (['css', 'scss', 'less'].includes(label)) return new CssWorker()
    if (['html', 'razor', 'handlebars'].includes(label)) return new HtmlWorker()
    if (label === 'json') return new JsonWorker()
    return new EditorWorker()
  }
}

// What Monaco knows about these languages itself, except for what the app does its own way: the tags with a preview
// (commands/htmlElements.ts), and going to a class or a file (commands/navigation.ts).
for (const language of [monaco.html.htmlDefaults, monaco.html.razorDefaults]) {
  language.setModeConfiguration({ ...language.modeConfiguration, completionItems: false, links: false })
}
monaco.css.cssDefaults.setModeConfiguration({ ...monaco.css.cssDefaults.modeConfiguration, definitions: false })
// appsettings.json and the like can have comments.
monaco.json.jsonDefaults.setDiagnosticsOptions({ ...monaco.json.jsonDefaults.diagnosticsOptions, allowComments: true, trailingCommas: 'ignore' })

// Every Monaco editor in the app takes its colors from the theme variables in style.css, so it looks like the
// rest, and follows Settings.
function defineTheme() {
  const color = (name: string) => monacoColor(themeValue(name))
  const rule = (token: string, name: string) => ({ token, foreground: color(name).slice(1, 7) })
  monaco.editor.defineTheme('ide-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      rule('', '--editor-foreground'),
      rule('keyword', '--syntax-keyword'),
      rule('string', '--syntax-string'),
      rule('number', '--syntax-number'),
      rule('comment', '--syntax-comment')
    ],
    colors: {
      'editor.background': color('--editor-background'),
      'editor.foreground': color('--editor-foreground'),
      'editor.selectionBackground': color('--editor-selection'),
      'editor.lineHighlightBackground': color('--editor-line-highlight'),
      'editor.lineHighlightBorder': color('--editor-line-highlight'),
      'editorLineNumber.foreground': color('--editor-line-numbers'),
      'editorGutter.background': color('--editor-background'),
      'scrollbar.shadow': '#00000000',
      'scrollbarSlider.background': color('--scrollbar-thumb'),
      'scrollbarSlider.hoverBackground': color('--scrollbar-thumb-hover'),
      'scrollbarSlider.activeBackground': color('--scrollbar-thumb-active')
    }
  })
}

// Monaco takes #rrggbb or #rrggbbaa only.
function monacoColor(value: string) {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])([0-9a-f])?$/i.exec(value)
  if (short) return '#' + short.slice(1).filter(Boolean).map((c) => c + c).join('')
  return /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value) ? value : '#ff00ff'
}

// What Settings > Editor changes, for every editor.
function userOptions(): monaco.editor.IEditorOptions {
  const e = settings().editor
  const scrollbarSize = parseInt(themeValue('--scrollbar-size')) || 10
  return {
    fontFamily: e.fontFamily,
    fontSize: e.fontSize,
    lineHeight: e.lineHeight,
    fontLigatures: e.fontLigatures,
    wordWrap: e.wordWrap,
    lineNumbers: e.lineNumbers,
    minimap: { enabled: e.minimap },
    renderWhitespace: e.renderWhitespace,
    renderLineHighlight: e.renderLineHighlight,
    cursorStyle: e.cursorStyle,
    cursorBlinking: e.cursorBlinking,
    bracketPairColorization: { enabled: e.bracketPairColorization },
    stickyScroll: { enabled: e.stickyScroll },
    smoothScrolling: e.smoothScrolling,
    scrollbar: { verticalScrollbarSize: scrollbarSize, horizontalScrollbarSize: scrollbarSize, useShadows: false }
  }
}

defineTheme()

export const editorDefaults: monaco.editor.IStandaloneEditorConstructionOptions = {
  theme: 'ide-dark',
  automaticLayout: true,
  // Completion comes from Roslyn (commands/completion.ts), not from the words in the file.
  wordBasedSuggestions: 'off',
  // Used to rename a name in several places at once (commands/linkedRename.ts).
  linkedEditing: true,
  quickSuggestions: { other: true, comments: false, strings: false },
  ...userOptions()
}

// The editor the person is in, or was in last: every group of tabs has its own. What is set up on an editor goes through
// onEditor, as more can come.
export let editor: monaco.editor.IStandaloneCodeEditor

const editors = new Set<monaco.editor.IStandaloneCodeEditor>()
const listeners = new Set<(created: monaco.editor.IStandaloneCodeEditor) => void>()

export function allEditors() {
  return [...editors]
}

// For every editor with files, also ones that are made later. Dispose to stop hearing about new ones.
export function onEditor(listener: (created: monaco.editor.IStandaloneCodeEditor) => void): monaco.IDisposable {
  listeners.add(listener)
  for (const existing of editors) listener(existing)
  return { dispose: () => listeners.delete(listener) }
}

export function createEditor(container: HTMLElement) {
  const created = monaco.editor.create(container, { ...editorDefaults, ...userOptions() })
  editors.add(created)
  editor ??= created
  created.onDidChangeModel(({ newModelUrl }) => {
    const path = newModelUrl && pathOf(newModelUrl)
    created.updateOptions({ readOnly: path ? readOnlyPaths.has(path) : false })
  })
  for (const listener of listeners) listener(created)
  return created
}

export function activateEditor(target: monaco.editor.IStandaloneCodeEditor) {
  editor = target
}

export function disposeEditor(target: monaco.editor.IStandaloneCodeEditor) {
  editors.delete(target)
  target.setModel(null)
  target.dispose()
}

function applyIndentation(model: monaco.editor.ITextModel) {
  const { tabSize, insertSpaces, detectIndentation } = settings().editor
  if (detectIndentation) model.detectIndentation(insertSpaces, tabSize)
  else model.updateOptions({ tabSize, insertSpaces })
}

onSettingsChanged(() => {
  defineTheme()
  monaco.editor.setTheme('ide-dark')
  for (const e of monaco.editor.getEditors()) e.updateOptions(userOptions())
  for (const model of monaco.editor.getModels()) applyIndentation(model)
})

// The path as the server knows it, per model: Uri.fsPath would lowercase the drive letter.
const paths = new Map<string, string>()

export function getOrCreateModel(path: string, text: string) {
  const uri = monaco.Uri.file(path)
  paths.set(uri.toString(), path)
  const existing = monaco.editor.getModel(uri)
  if (existing) return existing
  const model = monaco.editor.createModel(text, languageFor(path), uri)
  applyIndentation(model)
  return model
}

export function pathOf(uri: monaco.Uri) {
  return paths.get(uri.toString()) ?? null
}

// Every file the app holds the text of: open as a tab or not, a closed tab keeps its model. A change from the
// server to one of these has to go through its model, or the model is out of date with the disk.
export function loadedPaths() {
  return monaco.editor
    .getModels()
    .map((model) => pathOf(model.uri))
    .filter((path): path is string => path !== null)
}

// Library source from SourceLink: to read, not to change. Remembered, as these files come back as tabs.
const readOnlyPaths = new Set<string>(JSON.parse(localStorage.getItem('readOnlyPaths') ?? '[]'))

export function markReadOnly(path: string) {
  readOnlyPaths.add(path)
  localStorage.setItem('readOnlyPaths', JSON.stringify([...readOnlyPaths]))
}

export function isReadOnly(path: string) {
  return readOnlyPaths.has(path)
}

const xmlExtensions = ['.csproj', '.props', '.targets', '.slnx', '.config', '.resx', '.xaml']

function languageFor(path: string) {
  const lower = path.toLowerCase()
  if (xmlExtensions.some((e) => lower.endsWith(e))) return 'xml'
  // Monaco only knows .cshtml as Razor.
  if (lower.endsWith('.razor')) return 'razor'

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

// For a file that is open but not in front: its own undo stack, nothing moves in the editor.
// As one undo step of its own, so the file's own undo takes exactly these edits back.
export function applyEditsTo(model: monaco.editor.ITextModel, edits: TextEdit[]) {
  model.pushStackElement()
  model.pushEditOperations(
    [],
    edits.map((edit) => {
      const start = model.getPositionAt(edit.start)
      const end = model.getPositionAt(edit.start + edit.length)
      return { range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column), text: edit.newText }
    }),
    () => null
  )
  model.pushStackElement()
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
