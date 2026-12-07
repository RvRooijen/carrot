import { allEditors, editor as activeEditor, monaco } from '../editor'
import { onWindow } from '../windows'

// For an action the person asked for and waits on: a card at the cursor with what it is doing and for how long,
// the editor dimmed and read-only meanwhile, and Esc to cancel. What the editor does by itself uses the quiet
// bar in progress.ts instead.

let active: { cancel: () => void } | null = null

// Resolves with what work gives, or null when cancelled.
export async function whileRequested<T>(label: string, work: () => Promise<T>, cancel?: () => void): Promise<T | null> {
  if (active) return null
  // The one it started in, also when the person goes to another one meanwhile.
  const editor = activeEditor

  const node = document.createElement('div')
  node.className = 'busy-card'
  node.innerHTML = `<span class="spinner"></span><span class="label"></span><span class="elapsed"></span><span class="hint">Esc to cancel</span>`
  node.querySelector('.label')!.textContent = label
  const elapsed = node.querySelector<HTMLElement>('.elapsed')!

  const position = editor.getPosition()
  const widget: monaco.editor.IContentWidget = {
    getId: () => 'ide.busy',
    getDomNode: () => node,
    getPosition: () =>
      position && editor.getModel()
        ? { position, preference: [monaco.editor.ContentWidgetPositionPreference.BELOW, monaco.editor.ContentWidgetPositionPreference.ABOVE] }
        : null
  }
  // Without a file open there is no cursor to stand next to: then it sits at the top of the editor.
  const overlay: monaco.editor.IOverlayWidget = {
    getId: () => 'ide.busy.overlay',
    getDomNode: () => node,
    getPosition: () => ({ preference: monaco.editor.OverlayWidgetPositionPreference.TOP_CENTER })
  }
  const anchored = Boolean(position && editor.getModel())
  if (anchored) editor.addContentWidget(widget)
  else editor.addOverlayWidget(overlay)

  const container = editor.getContainerDomNode()
  const wasReadOnly = editor.getOption(monaco.editor.EditorOption.readOnly)
  container.classList.add('busy')
  editor.updateOptions({ readOnly: true })

  const started = Date.now()
  const timer = window.setInterval(() => (elapsed.textContent = `${Math.round((Date.now() - started) / 1000)}s`), 1000)

  let cancelled = false
  let stopWaiting: () => void = () => {}
  const cancelledPromise = new Promise<null>((resolve) => (stopWaiting = () => resolve(null)))
  active = {
    cancel: () => {
      cancelled = true
      cancel?.()
      stopWaiting()
    }
  }

  try {
    const result = await Promise.race([work(), cancelledPromise])
    return cancelled ? null : result
  } finally {
    window.clearInterval(timer)
    active = null
    // Its group can be closed by now.
    if (allEditors().includes(editor)) {
      if (anchored) editor.removeContentWidget(widget)
      else editor.removeOverlayWidget(overlay)
      container.classList.remove('busy')
      editor.updateOptions({ readOnly: wasReadOnly })
      if (editor === activeEditor) editor.focus()
    }
  }
}

onWindow((target) =>
  target.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && active) {
        e.preventDefault()
        e.stopPropagation()
        active.cancel()
      }
    },
    true
  )
)
