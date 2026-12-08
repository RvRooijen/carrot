import { editor, monaco, onEditor, pathOf } from '../editor'
import { git, gitState, headText, onGitChanged, relative } from '../git'
import { diffLines, type LineChange } from '../lineDiff'
import { settings } from '../settings'
import { setStatus } from '../ui/status'
import { windowOf } from '../windows'

// In the margin of a file, what is not as it is in the last commit: a stripe beside lines that are new or changed, and a
// mark where lines went away. A click on it shows what was there, to put it back. And blame: who changed each line last,
// in the place of the line numbers.

interface Marks {
  changes: LineChange[]
  // The lines of the last commit.
  before: string[]
  decorations: monaco.editor.IEditorDecorationsCollection
}

const marks = new WeakMap<monaco.editor.IStandaloneCodeEditor, Marks>()
const timers = new WeakMap<monaco.editor.IStandaloneCodeEditor, number>()

export function registerGitGutter() {
  onEditor((target) => {
    target.onDidChangeModel(() => {
      stopBlame(target)
      void update(target)
    })
    target.onDidChangeModelContent(() => {
      window.clearTimeout(timers.get(target))
      timers.set(target, window.setTimeout(() => void update(target), 250))
    })
    target.onMouseDown((event) => {
      const line = event.target.position?.lineNumber
      if (event.target.type !== monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS || !line) return
      const found = marks.get(target)
      const change = found?.changes.find((candidate) => markedLines(candidate, target.getModel()!.getLineCount()).includes(line))
      if (found && change) showBefore(target, found, change, event.event.posx, event.event.posy)
    })
  })
  onGitChanged(() => {
    for (const target of monaco.editor.getEditors()) void update(target as monaco.editor.IStandaloneCodeEditor)
  })
}

// The lines of the file as it is now that a change is shown beside.
function markedLines(change: LineChange, lineCount: number) {
  if (change.newStart === change.newEnd) return [Math.min(change.newStart + 1, lineCount)]
  return Array.from({ length: change.newEnd - change.newStart }, (_, index) => change.newStart + 1 + index)
}

async function update(target: monaco.editor.IStandaloneCodeEditor) {
  const model = target.getModel()
  const path = model && pathOf(model.uri)
  const before = path && gitState() ? await headText(path) : null
  if (target.getModel() !== model) return

  const existing = marks.get(target)
  if (!model || before === null || before === undefined) {
    existing?.decorations.clear()
    marks.delete(target)
    return
  }

  const oldLines = before.split(/\r?\n/)
  const changes = diffLines(oldLines, model.getLinesContent())
  const decorations = changes.flatMap((change) => {
    const kind = change.newStart === change.newEnd ? 'git-gutter-deleted' : change.oldStart === change.oldEnd ? 'git-gutter-added' : 'git-gutter-modified'
    return markedLines(change, model.getLineCount()).map((line) => ({
      range: new monaco.Range(line, 1, line, 1),
      options: { linesDecorationsClassName: `git-gutter ${kind}`, stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges }
    }))
  })
  if (existing) existing.decorations.set(decorations)
  marks.set(target, { changes, before: oldLines, decorations: existing?.decorations ?? target.createDecorationsCollection(decorations) })
}

let popup: HTMLElement | null = null

function closePopup() {
  popup?.remove()
  popup = null
}

function showBefore(target: monaco.editor.IStandaloneCodeEditor, found: Marks, change: LineChange, x: number, y: number) {
  closePopup()
  const view = windowOf(target.getDomNode()!)
  const old = found.before.slice(change.oldStart, change.oldEnd)

  popup = view.document.createElement('div')
  popup.className = 'git-before'
  const title = view.document.createElement('div')
  title.className = 'title'
  title.textContent = old.length ? 'In the last commit' : 'New since the last commit'
  const revert = view.document.createElement('button')
  revert.textContent = 'Revert block'
  revert.onclick = () => {
    closePopup()
    const model = target.getModel()
    if (!model) return
    const lines = model.getLinesContent()
    const text = [...lines.slice(0, change.newStart), ...old, ...lines.slice(change.newEnd)].join(model.getEOL())
    // As an edit, so that Ctrl+Z brings it back.
    target.executeEdits('git', [{ range: model.getFullModelRange(), text }])
    target.focus()
  }
  title.append(revert)
  popup.append(title)
  if (old.length) {
    const text = view.document.createElement('pre')
    text.textContent = old.join('\n')
    popup.append(text)
  }
  view.document.body.append(popup)
  popup.style.left = `${Math.min(x + 8, view.innerWidth - popup.offsetWidth - 8)}px`
  popup.style.top = `${Math.min(y + 8, view.innerHeight - popup.offsetHeight - 8)}px`

  const close = (event: Event) => {
    if (popup?.contains(event.target as Node)) return
    closePopup()
    view.removeEventListener('mousedown', close, true)
    view.removeEventListener('keydown', close, true)
  }
  // After this click.
  view.setTimeout(() => {
    view.addEventListener('mousedown', close, true)
    view.addEventListener('keydown', close, true)
  })
}

// ---- Blame

const blamed = new WeakSet<monaco.editor.IStandaloneCodeEditor>()

function stopBlame(target: monaco.editor.IStandaloneCodeEditor) {
  if (!blamed.delete(target)) return
  target.updateOptions({ lineNumbers: settings().editor.lineNumbers, lineNumbersMinChars: 5 })
}

// Who changed each line last and when, in front of its number. Again to take it away.
export async function toggleBlame() {
  const target = editor
  if (blamed.has(target)) return stopBlame(target)

  const model = target.getModel()
  const rel = model && relative(pathOf(model.uri) ?? '')
  if (!model || !rel) return setStatus('This file is not in a git repository')
  // As the text is in the editor, so the lines are the ones you see.
  const result = await git(['blame', '--line-porcelain', '--contents', '-', '--', rel], model.getValue())
  if (result.code !== 0) return setStatus((result.err || 'git blame failed').trim().split('\n')[0])
  if (target.getModel() !== model) return

  const labels: string[] = []
  let author = ''
  let time = 0
  let isYours = false
  for (const line of result.out.split('\n')) {
    if (/^[0-9a-f]{40} /.test(line)) isYours = /^0{40} /.test(line)
    else if (line.startsWith('author ')) author = line.slice(7)
    else if (line.startsWith('author-time ')) time = Number(line.slice(12))
    else if (line.startsWith('\t')) labels.push(isYours ? 'not committed' : `${new Date(time * 1000).toISOString().slice(0, 10)} ${author}`)
  }
  const width = Math.min(28, Math.max(...labels.map((label) => label.length), 0))
  blamed.add(target)
  target.updateOptions({
    lineNumbers: (line) => `${(labels[line - 1] ?? '').slice(0, width).padEnd(width, '\u00a0')}\u00a0\u00a0${String(line).padStart(4, '\u00a0')}`,
    lineNumbersMinChars: width + 7
  })
}
