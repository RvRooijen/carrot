// The windows of the app: the main one, and the ones tabs were pulled into. Those are opened with window.open, so they
// share this script with the main window, and with that the models, the settings and everything else. What is different
// per window is its document; popups and shortcuts have to go to the one the person is in.

const listeners: ((target: Window) => void)[] = []
const others = new Set<Window>()
// The one used last is first.
let order: Window[] = [window]

// For every window, also ones that are opened later.
export function onWindow(listener: (target: Window) => void) {
  listeners.push(listener)
  for (const target of [window, ...others]) listener(target)
}

// The window the person is in, or was in last.
export function activeWindow() {
  return order[0]
}

export function windowsInFront() {
  return order
}

export function windowOf(element: Element) {
  return element.ownerDocument.defaultView ?? window
}

export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

// onClosing: when the person closes it, with what is in the window still there.
export function openWindow(bounds: Bounds, onClosing: () => void) {
  const features = `popup,left=${Math.round(bounds.x)},top=${Math.round(bounds.y)},width=${Math.round(bounds.width)},height=${Math.round(bounds.height)}`
  const opened = window.open('about:blank', '_blank', features)
  if (!opened) return null

  // Monaco tells windows apart by this number when it waits for an animation frame.
  Object.defineProperty(opened, 'vscodeWindowId', { value: nextId++ })
  // A blank page has no doctype, and with that other rules for its layout.
  opened.document.write('<!doctype html><html><head><title>Carrot</title></head><body></body></html>')
  opened.document.close()
  opened.document.body.className = 'tab-window'
  mirrorStyles(opened)

  others.add(opened)
  let isLeaving = false
  opened.addEventListener('beforeunload', () => {
    if (isLeaving) return
    isLeaving = true
    if (!isUnloading) onClosing()
    others.delete(opened)
    order = order.filter((target) => target !== opened)
  })
  followFocus(opened)
  order.unshift(opened)
  for (const listener of listeners) listener(opened)
  return opened
}

let nextId = 2

function followFocus(target: Window) {
  const toFront = () => (order = [target, ...order.filter((other) => other !== target)])
  target.addEventListener('focus', toFront)
  target.addEventListener('pointerdown', toFront, true)
}
followFocus(window)

// The main window goes away or loads again: the others go along, as their script is the main window's.
let isUnloading = false
const unloadListeners: (() => void)[] = []

export function onUnload(listener: () => void) {
  unloadListeners.push(listener)
}

window.addEventListener('beforeunload', () => {
  for (const listener of unloadListeners) listener()
  isUnloading = true
  for (const target of [...others]) target.close()
})

// The stylesheets of the main window, kept the same: Vite and Monaco add and change them while the app runs.
function mirrorStyles(target: Window) {
  const head = target.document.head
  const copies = new Map<Element, { copy: HTMLElement; text: string }>()

  const textOf = (source: HTMLStyleElement) => {
    // Rules that were added from script are not in the text of the element.
    const rules = source.sheet?.cssRules
    const isFromScript = !source.textContent?.trim() && rules?.length
    return isFromScript ? [...rules].map((rule) => rule.cssText).join('\n') : (source.textContent ?? '')
  }

  const sync = () => {
    const sources = [...document.querySelectorAll<HTMLStyleElement | HTMLLinkElement>('head style, head link[rel="stylesheet"]')]
    for (const [source, { copy }] of copies) {
      if (sources.includes(source as HTMLStyleElement)) continue
      copy.remove()
      copies.delete(source)
    }
    for (const source of sources) {
      const known = copies.get(source)
      if (source instanceof HTMLLinkElement) {
        if (known?.text === source.href) continue
        known?.copy.remove()
        const copy = target.document.createElement('link')
        copy.rel = 'stylesheet'
        copy.href = source.href
        head.append(copy)
        copies.set(source, { copy, text: source.href })
        continue
      }
      const text = textOf(source)
      if (known?.text === text) continue
      const copy = known?.copy ?? target.document.createElement('style')
      copy.textContent = text
      if (!known) head.append(copy)
      copies.set(source, { copy, text })
    }
    // The theme of Settings is on the root element.
    target.document.documentElement.style.cssText = document.documentElement.style.cssText
  }

  sync()
  const observer = new MutationObserver(sync)
  observer.observe(document.head, { childList: true, characterData: true, subtree: true })
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
  // A rule added from script is no mutation.
  const timer = window.setInterval(sync, 2000)
  target.addEventListener('beforeunload', () => {
    observer.disconnect()
    window.clearInterval(timer)
  })
}
