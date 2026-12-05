import { rpc } from '../rpc'
import type { Page } from '../ui/tabs'
import type { ViewInfo, ViewManifest } from '../../../shared/protocol'
import { keptEvents, onEvents, onRunState } from './router'
import { ViewFrame } from './viewFrame'
import { deleteView, onViewsChanged, reveal, saveManifest, updateView, viewNotes } from './views'

// One view in a tab of its own, as big as the tab and always in detail. It follows the run like the canvas does.
export function viewPage(type: string, close: () => void): Page {
  const element = document.createElement('div')
  element.className = 'view-page'
  element.innerHTML = `
    <div class="class-header">
      <span class="class-name"></span>
      <span class="class-errors"></span>
      <span class="class-note"></span>
      <span class="class-actions"></span>
    </div>
    <div class="view-page-holder"></div>`
  const title = element.querySelector<HTMLElement>('.class-name')!
  const errors = element.querySelector<HTMLElement>('.class-errors')!
  const note = element.querySelector<HTMLElement>('.class-note')!
  const actions = element.querySelector<HTMLElement>('.class-actions')!
  const holder = element.querySelector<HTMLElement>('.view-page-holder')!

  let view: ViewInfo | null = null
  let frame: ViewFrame | null = null
  let manifest: ViewManifest | null = null
  let size = { width: 0, height: 0 }
  title.textContent = type.split(/[.+]/).pop()!

  const showNote = () => {
    note.textContent = view ? viewNotes(view, manifest) : ''
    note.title = view?.missing.join('\n') ?? ''
  }

  const load = () => {
    if (!frame || !size.width || !size.height) return
    errors.textContent = ''
    manifest = null
    frame.load(size.width, size.height, 'detail')
  }

  const button = (label: string, tooltip: string, run: () => void) => {
    const b = document.createElement('button')
    b.textContent = label
    b.title = tooltip
    b.onclick = run
    actions.append(b)
  }

  // The view as it is on disk now: gone closes the tab, changed html loads again.
  const read = async () => {
    const views = await rpc('getViews', {}).catch(() => null)
    if (!views) return
    const found = views.find((v) => v.type === type)
    if (!found) {
      close()
      return
    }
    const changed = found.html !== view?.html
    view = found
    title.textContent = found.name
    title.title = found.type
    actions.replaceChildren()
    if (found.missing.length) button('Update view', 'The class changed since this view was made: let Claude update it', () => updateView(found))
    button('Code', `Go to ${found.type}`, () => reveal(found.type, null, null))
    button('Reload', 'Load the view again', load)
    button('✕', 'Delete this view', () => deleteView(found))
    showNote()

    if (!changed) return
    frame?.dispose()
    frame = new ViewFrame(found, {
      onReady: async (asked) => {
        manifest = asked
        frame!.deliver(keptEvents())
        try {
          view = await saveManifest(view!, asked)
        } catch (error) {
          errors.textContent = '●'
          errors.title = String(error)
        }
        showNote()
      },
      onReveal: (target) => reveal(target.type, target.member, target.find),
      onError: (message) => {
        errors.textContent = '●'
        errors.title = message
      }
    })
    holder.append(frame.element)
    load()
  }

  // Hidden, the holder has no size: the view keeps the one it had.
  const resized = new ResizeObserver(() => {
    const width = holder.clientWidth
    const height = holder.clientHeight
    if (!width || !height || (width === size.width && height === size.height)) return
    const first = !size.width
    size = { width, height }
    if (first) load()
    else frame?.resize(width, height, 'detail')
  })
  resized.observe(holder)

  const stopEvents = onEvents((events) => frame?.deliver(events))
  const stopRunState = onRunState(showNote)
  const stopViews = onViewsChanged(() => void read())
  void read()

  return {
    title: title.textContent,
    tooltip: `View of ${type}`,
    element,
    onShow: () => {},
    onHide: () => {},
    onClose: () => {
      resized.disconnect()
      stopEvents()
      stopRunState()
      stopViews()
      frame?.dispose()
    }
  }
}
