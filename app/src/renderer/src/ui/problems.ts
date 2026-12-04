import { monaco } from '../editor'
import { rpc } from '../rpc'
import type { DiagnosticInfo } from '../../../shared/protocol'

// Squiggles for open files and the Problems panel for the whole solution, both from Roslyn's in-memory state.

const panel = document.getElementById('problems')!
const header = panel.querySelector<HTMLElement>('.problems-header')!
const counts = panel.querySelector<HTMLElement>('.counts')!
const list = panel.querySelector<HTMLElement>('.problems-list')!

const severities = {
  error: monaco.MarkerSeverity.Error,
  warning: monaco.MarkerSeverity.Warning,
  info: monaco.MarkerSeverity.Info,
  hidden: monaco.MarkerSeverity.Hint
}

let navigate: (path: string, offset: number) => void = () => {}

export function initProblems(onNavigate: (path: string, offset: number) => void) {
  navigate = onNavigate
  header.onclick = toggleProblems
}

export function toggleProblems() {
  panel.classList.toggle('collapsed')
}

export async function refreshFile(path: string) {
  const model = monaco.editor.getModel(monaco.Uri.file(path))
  if (!model) return

  const version = model.getVersionId()
  const diagnostics = await rpc('getDiagnostics', { path })
  // Offsets belong to the text as it was; a newer refresh follows any edit.
  if (model.isDisposed() || model.getVersionId() !== version) return

  monaco.editor.setModelMarkers(
    model,
    'roslyn',
    diagnostics.map((d) => {
      const start = model.getPositionAt(d.start)
      const end = model.getPositionAt(d.start + Math.max(d.length, 1))
      return {
        severity: severities[d.severity],
        message: d.message,
        code: d.id,
        startLineNumber: start.lineNumber,
        startColumn: start.column,
        endLineNumber: end.lineNumber,
        endColumn: end.column,
        tags: d.unnecessary ? [monaco.MarkerTag.Unnecessary] : []
      }
    })
  )
}

let solutionTimer: number | undefined

// Debounced: an edit in one file can break others, but a full pass after every keystroke is too much.
export function scheduleSolutionRefresh(delay = 800) {
  window.clearTimeout(solutionTimer)
  solutionTimer = window.setTimeout(refreshSolution, delay)
}

async function refreshSolution() {
  const diagnostics = await rpc('getSolutionDiagnostics', {})
  if (diagnostics) renderProblems(diagnostics)
}

function renderProblems(diagnostics: DiagnosticInfo[]) {
  const errors = diagnostics.filter((d) => d.severity === 'error').length
  const warnings = diagnostics.length - errors
  counts.innerHTML = `<span class="count error">✖ ${errors}</span><span class="count warning">⚠ ${warnings}</span>`

  list.replaceChildren(
    ...diagnostics.map((d) => {
      const row = document.createElement('div')
      row.className = `problem ${d.severity}`
      row.innerHTML = `<span class="severity">${d.severity === 'error' ? '✖' : '⚠'}</span><span class="message"></span><span class="where"></span>`
      row.querySelector('.message')!.textContent = d.message
      row.querySelector('.where')!.textContent = `${d.path.split(/[\\/]/).pop()}:${d.line}:${d.column}  ${d.id}`
      row.title = d.path
      row.onclick = () => navigate(d.path, d.start)
      return row
    })
  )

  if (diagnostics.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'problems-empty'
    empty.textContent = 'No problems'
    list.append(empty)
  }
}
