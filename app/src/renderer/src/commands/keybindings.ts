import { openDocument, saveActive, saveAll } from '../documents'
import { allEditors, editor, monaco, onEditor, pathOf } from '../editor'
import { rpc } from '../rpc'
import { onSettingsChanged, settings } from '../settings'
import { onWindow } from '../windows'
import { toggle } from '../ui/bottomPanel'
import { isModalOpen } from '../ui/modal'
import { togglePreview } from '../ui/previewTab'
import { toggleProblems } from '../ui/problems'
import { showSearch } from '../ui/searchPopup'
import { showFind } from '../ui/findPopup'
import { openGit } from '../ui/gitTab'
import { showSettings } from '../ui/settingsWindow'
import { setStatus } from '../ui/status'
import { closeActiveTab } from '../ui/tabs'
import { build, run, stop } from './buildRun'
import { extractMethod, rename, safeDelete, showGenerate, showSymbolActions } from './codeActions'
import { back, forward } from './history'
import { toggleBlame } from './gitGutter'
import { findUsages, goToDefinition } from './navigation'
import { redo, undo } from './operations'

// Keys are written as Settings shows them: modifiers and a key joined with +, a chord as two of those with a space
// between, like "Ctrl+R R". Editor commands only work while the editor has focus; the others anywhere, but not
// while a modal window is open.

export interface Command {
  id: string
  label: string
  scope: 'editor' | 'global'
  keys: string[]
  run: () => void
}

export const commands: Command[] = [
  { id: 'ide.save', label: 'Save', scope: 'editor', keys: ['Ctrl+S'], run: saveActive },
  {
    id: 'ide.saveAll',
    label: 'Save all',
    scope: 'editor',
    keys: ['Ctrl+Shift+S'],
    run: async () => {
      await saveAll()
      setStatus('Saved all files')
    }
  },
  { id: 'ide.closeTab', label: 'Close tab', scope: 'global', keys: ['Ctrl+F4'], run: closeActiveTab },
  { id: 'ide.actions', label: 'Symbol actions', scope: 'editor', keys: ['Alt+Enter'], run: showSymbolActions },
  { id: 'ide.generate', label: 'Generate', scope: 'editor', keys: ['Alt+Insert'], run: showGenerate },
  { id: 'ide.undo', label: 'Undo', scope: 'editor', keys: ['Ctrl+Z'], run: undo },
  { id: 'ide.redo', label: 'Redo', scope: 'editor', keys: ['Ctrl+Y', 'Ctrl+Shift+Z'], run: redo },
  { id: 'ide.rename', label: 'Rename', scope: 'editor', keys: ['Ctrl+R R', 'Ctrl+R Ctrl+R'], run: rename },
  { id: 'ide.extractMethod', label: 'Extract method', scope: 'editor', keys: ['Ctrl+R M', 'Ctrl+R Ctrl+M'], run: extractMethod },
  { id: 'ide.safeDelete', label: 'Safe delete', scope: 'editor', keys: ['Ctrl+R D', 'Ctrl+R Ctrl+D'], run: safeDelete },
  { id: 'ide.goToDefinition', label: 'Go to definition', scope: 'editor', keys: ['F12'], run: goToDefinition },
  { id: 'ide.findUsages', label: 'Find usages', scope: 'editor', keys: ['Shift+F12'], run: findUsages },
  { id: 'ide.preview', label: 'Preview and back', scope: 'global', keys: ['Alt+P'], run: togglePreview },
  {
    id: 'ide.search',
    label: 'Search everywhere',
    scope: 'global',
    keys: ['Ctrl+T'],
    run: () =>
      showSearch({
        search: (query) => rpc('search', { query }),
        onChoose: (result, line) =>
          openDocument(result.path, line !== undefined ? { line, column: 1 } : result.kind === 'file' ? undefined : result.offset)
      })
  },
  {
    id: 'ide.findInFiles',
    label: 'Find in files',
    scope: 'global',
    keys: ['Ctrl+Shift+F'],
    run: () => showFind(selectedOrWord(), (match) => openDocument(match.path, match.offset))
  },
  { id: 'ide.back', label: 'Back', scope: 'global', keys: ['Ctrl+-'], run: back },
  { id: 'ide.forward', label: 'Forward', scope: 'global', keys: ['Ctrl+Shift+-'], run: forward },
  { id: 'ide.build', label: 'Build', scope: 'global', keys: ['Ctrl+Shift+B'], run: build },
  { id: 'ide.run', label: 'Run', scope: 'global', keys: ['Shift+F10'], run: run },
  { id: 'ide.stop', label: 'Stop', scope: 'global', keys: ['Ctrl+F2'], run: stop },
  { id: 'ide.runPanel', label: 'Show run panel', scope: 'global', keys: ['Alt+4'], run: () => toggle('run') },
  { id: 'ide.problems', label: 'Show problems', scope: 'global', keys: ['Alt+6'], run: toggleProblems },
  { id: 'ide.git', label: 'Git: changes and commit', scope: 'global', keys: ['Alt+0'], run: () => void openGit('changes') },
  { id: 'ide.gitHistory', label: 'Git: history of this file', scope: 'editor', keys: ['Alt+H'], run: () => void openGit('history', editor.getModel() ? (pathOf(editor.getModel()!.uri) ?? undefined) : undefined) },
  { id: 'ide.gitBlame', label: 'Git: blame in the margin', scope: 'editor', keys: ['Alt+B'], run: () => void toggleBlame() },
  { id: 'ide.settings', label: 'Settings', scope: 'global', keys: ['Ctrl+Alt+S'], run: showSettings }
]

function keysOf(command: Command) {
  return settings().keybindings[command.id] ?? command.keys
}

let editorActions: monaco.IDisposable[] = []
let editorBindings: monaco.editor.IActionDescriptor[] = []
let globalBindings: { strokes: Stroke[]; run: () => void }[] = []

export function registerKeybindings() {
  apply()
  onSettingsChanged(apply)
  onEditor((created) => {
    if (!bound.has(created)) bind(created)
  })

  // Captured on window so these also work when the editor does not have focus.
  let pending: { strokes: Stroke[]; timer: number } | null = null
  const onKeyDown = (e: KeyboardEvent) => {
    if (isModalOpen() || isModifier(e.code)) return
    const stroke = strokeOf(e)
    const startsWith = (typed: Stroke[]) =>
      globalBindings.filter((b) => typed.every((s, i) => b.strokes[i] && sameStroke(s, b.strokes[i])))
    let typed = pending ? [...pending.strokes, stroke] : [stroke]
    let matching = startsWith(typed)
    if (pending) {
      window.clearTimeout(pending.timer)
      pending = null
      // Not the second key of a chord: a key on its own.
      if (matching.length === 0) matching = startsWith((typed = [stroke]))
    }
    if (matching.length === 0) return
    e.preventDefault()
    e.stopPropagation()
    const complete = matching.find((b) => b.strokes.length === typed.length)
    if (complete) complete.run()
    else pending = { strokes: typed, timer: window.setTimeout(() => (pending = null), 1500) }
  }
  onWindow((target) => target.addEventListener('keydown', onKeyDown, true))
}

function apply() {
  for (const action of editorActions) action.dispose()
  editorActions = []
  editorBindings = []
  globalBindings = []

  for (const command of commands) {
    const parsed = keysOf(command)
      .map(parseKeys)
      .filter((strokes): strokes is Stroke[] => strokes !== null)
    if (command.scope === 'editor') {
      const keybindings = parsed.map(monacoKeybinding).filter((k): k is number => k !== null)
      editorBindings.push({ id: command.id, label: command.label, keybindings, run: command.run })
    } else {
      for (const strokes of parsed) globalBindings.push({ strokes, run: command.run })
    }
  }
  allEditors().forEach(bind)
}

const bound = new WeakSet<monaco.editor.IStandaloneCodeEditor>()

function bind(target: monaco.editor.IStandaloneCodeEditor) {
  bound.add(target)
  for (const binding of editorBindings) editorActions.push(target.addAction(binding))
}

// What to search for to start with: the selection if it is on one line, else the word at the cursor.
function selectedOrWord() {
  const model = editor.getModel()
  const selection = editor.getSelection()
  if (!model || !selection) return ''
  if (!selection.isEmpty() && selection.startLineNumber === selection.endLineNumber) return model.getValueInRange(selection)
  return model.getWordAtPosition(selection.getPosition())?.word ?? ''
}

// One key press: modifiers and the key as KeyboardEvent.code has it.
export interface Stroke {
  ctrl: boolean
  shift: boolean
  alt: boolean
  code: string
}

// Keys written as a character, and the ones whose name differs from their code.
const keyCodes: Record<string, string> = {
  '-': 'Minus',
  '=': 'Equal',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  ';': 'Semicolon',
  "'": 'Quote',
  ',': 'Comma',
  '.': 'Period',
  '/': 'Slash',
  '\\': 'Backslash',
  '`': 'Backquote',
  Up: 'ArrowUp',
  Down: 'ArrowDown',
  Left: 'ArrowLeft',
  Right: 'ArrowRight'
}
const keyNames = Object.fromEntries(Object.entries(keyCodes).map(([name, code]) => [code, name]))
const namedKeys = ['Enter', 'Tab', 'Escape', 'Space', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown']
// The numeric keypad's keys count as their counterparts.
const aliases: Record<string, string> = { NumpadSubtract: 'Minus', NumpadAdd: 'Equal', NumpadEnter: 'Enter' }

function codeOfKey(key: string): string | null {
  if (/^[A-Z]$/i.test(key)) return 'Key' + key.toUpperCase()
  if (/^[0-9]$/.test(key)) return 'Digit' + key
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(key)) return key
  if (namedKeys.includes(key)) return key
  return keyCodes[key] ?? null
}

function keyOfCode(code: string): string | null {
  code = aliases[code] ?? code
  if (/^Key[A-Z]$/.test(code)) return code.slice(3)
  if (/^Digit[0-9]$/.test(code)) return code.slice(5)
  if (/^F\d+$/.test(code) || namedKeys.includes(code)) return code
  return keyNames[code] ?? null
}

function parseKeys(text: string): Stroke[] | null {
  const strokes = text.trim().split(/\s+/).map(parseStroke)
  return strokes.length > 0 && strokes.length <= 2 && strokes.every((s) => s !== null) ? (strokes as Stroke[]) : null
}

function parseStroke(text: string): Stroke | null {
  // The last part is the key; "Ctrl+-" splits into Ctrl and -.
  const parts = text.split('+')
  const key = parts.pop()
  const modifiers = parts.map((p) => p.toLowerCase())
  const code = key && codeOfKey(key)
  if (!code || modifiers.some((m) => !['ctrl', 'shift', 'alt'].includes(m))) return null
  return { ctrl: modifiers.includes('ctrl'), shift: modifiers.includes('shift'), alt: modifiers.includes('alt'), code }
}

export function isModifier(code: string) {
  return /^(Control|Shift|Alt|Meta|OS)(Left|Right)?$/.test(code)
}

export function strokeOf(e: KeyboardEvent): Stroke {
  return { ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, code: aliases[e.code] ?? e.code }
}

// As Settings writes it, or null for a key it has no name for.
export function formatStroke(stroke: Stroke) {
  const key = keyOfCode(stroke.code)
  if (!key) return null
  return [stroke.ctrl && 'Ctrl', stroke.shift && 'Shift', stroke.alt && 'Alt', key].filter(Boolean).join('+')
}

function sameStroke(a: Stroke, b: Stroke) {
  return a.ctrl === b.ctrl && a.shift === b.shift && a.alt === b.alt && a.code === b.code
}

function monacoKeybinding(strokes: Stroke[]): number | null {
  const { KeyMod, KeyCode } = monaco
  const codes = strokes.map((s) => {
    const name = s.code.startsWith('Arrow') ? s.code.slice(5) + 'Arrow' : s.code
    const keyCode = KeyCode[name as keyof typeof KeyCode]
    if (keyCode === undefined) return null
    return (s.ctrl ? KeyMod.CtrlCmd : 0) | (s.shift ? KeyMod.Shift : 0) | (s.alt ? KeyMod.Alt : 0) | keyCode
  })
  if (codes.some((c) => c === null)) return null
  return codes.length === 2 ? KeyMod.chord(codes[0]!, codes[1]!) : codes[0]!
}
