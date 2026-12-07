import { activeWindow, windowOf, windowsInFront } from '../windows'
import { icons } from './icons'

// A modal window over the app: a title bar to drag it by, with a close button, and the content below it.
// Closing with the button or Escape calls onCancel; the dialog then calls close() itself, after its own cleanup.

export interface ModalOptions {
  title: string
  // HTML in the title bar after the title, such as page links.
  header?: string
  body: string
  // Classes on the window, for its size and the dialog's own styles.
  className?: string
  // The window as a form, so Enter submits it.
  form?: boolean
  // A lighter overlay, for dialogs that let you look at the editor behind them.
  light?: boolean
  onCancel(): void
  // Escape from inside an element matching this is left to that element, such as an editor with its own widgets.
  ignoreEscapeIn?: string
}

export interface Modal {
  element: HTMLElement
  body: HTMLElement
  close(): void
}

export function isModalOpen() {
  return windowsInFront().some((target) => target.document.querySelector('.dialog-overlay') !== null)
}

export function openModal(options: ModalOptions): Modal {
  const overlay = document.createElement('div')
  overlay.className = options.light ? 'dialog-overlay light' : 'dialog-overlay'

  const frame = document.createElement(options.form ? 'form' : 'div')
  frame.className = ['dialog', options.className].filter(Boolean).join(' ')
  if (frame instanceof HTMLFormElement) frame.autocomplete = 'off'
  frame.innerHTML = `
    <div class="dialog-title">
      <span class="dialog-title-text"></span>
      ${options.header ?? ''}
      <button type="button" class="dialog-close icon-button" title="Close">${icons.close}</button>
    </div>
    <div class="dialog-body">${options.body}</div>`
  frame.querySelector('.dialog-title-text')!.textContent = options.title
  overlay.append(frame)

  const titleBar = frame.querySelector<HTMLElement>('.dialog-title')!
  frame.querySelector<HTMLButtonElement>('.dialog-close')!.onclick = () => options.onCancel()
  enableDragging(frame, titleBar)

  overlay.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return
    if (options.ignoreEscapeIn && (e.target as HTMLElement).closest(options.ignoreEscapeIn)) return
    e.preventDefault()
    options.onCancel()
  })

  activeWindow().document.body.append(overlay)
  return {
    element: frame,
    body: frame.querySelector<HTMLElement>('.dialog-body')!,
    close: () => overlay.remove()
  }
}

// Moved with a transform from where the overlay centers it; the title bar always stays on screen.
function enableDragging(frame: HTMLElement, titleBar: HTMLElement) {
  let x = 0
  let y = 0

  titleBar.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button, input, select, a')) return
    e.preventDefault()
    titleBar.setPointerCapture(e.pointerId)
    const rect = frame.getBoundingClientRect()
    const barHeight = titleBar.getBoundingClientRect().height
    // Where the window would be without the transform.
    const baseLeft = rect.left - x
    const baseTop = rect.top - y
    const grabX = e.clientX - x
    const grabY = e.clientY - y

    const { innerWidth, innerHeight } = windowOf(frame)
    const page = frame.ownerDocument.body

    const move = (e: PointerEvent) => {
      // At least 80px of the bar stays on screen horizontally, all of it vertically.
      x = clamp(baseLeft + e.clientX - grabX, 80 - rect.width, innerWidth - 80) - baseLeft
      y = clamp(baseTop + e.clientY - grabY, 0, innerHeight - barHeight) - baseTop
      frame.style.transform = `translate(${x}px, ${y}px)`
    }
    const up = () => {
      titleBar.removeEventListener('pointermove', move)
      titleBar.removeEventListener('pointerup', up)
      page.classList.remove('dragging-window')
    }
    titleBar.addEventListener('pointermove', move)
    titleBar.addEventListener('pointerup', up)
    page.classList.add('dragging-window')
  })
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)
