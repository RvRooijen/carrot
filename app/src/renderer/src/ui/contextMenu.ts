import { activeWindow, onWindow } from '../windows'

export type MenuItem =
  | { label: string; run: () => void; disabled?: boolean }
  | { label: string; items: MenuItem[]; disabled?: boolean }
  | 'separator'

let open: HTMLElement | null = null

export function closeContextMenu() {
  open?.remove()
  open = null
}

export function showContextMenu(x: number, y: number, items: MenuItem[], target = activeWindow()) {
  closeContextMenu()
  open = menu(items)
  target.document.body.append(open)
  keepOnScreen(open, x, y)
}

function menu(items: MenuItem[]) {
  const element = document.createElement('div')
  element.className = 'context-menu'
  let submenu: HTMLElement | null = null

  for (const item of items) {
    const row = document.createElement('div')
    element.append(row)
    if (item === 'separator') {
      row.className = 'separator'
      continue
    }

    const disabled = item.disabled || ('items' in item && item.items.length === 0)
    row.className = `item${disabled ? ' disabled' : ''}${'items' in item ? ' has-submenu' : ''}`
    row.textContent = item.label

    // A submenu is a child of its menu, so a click in it counts as inside the menu.
    row.onmouseenter = () => {
      submenu?.remove()
      submenu = null
      if (disabled || !('items' in item)) return
      submenu = menu(item.items)
      element.append(submenu)
      const bounds = row.getBoundingClientRect()
      const width = submenu.getBoundingClientRect().width
      const x = bounds.right + width > element.ownerDocument.defaultView!.innerWidth ? bounds.left - width : bounds.right
      keepOnScreen(submenu, x, bounds.top - 4)
    }
    if (!disabled && 'run' in item)
      row.onmousedown = (e) => {
        e.preventDefault()
        closeContextMenu()
        item.run()
      }
  }
  return element
}

function keepOnScreen(element: HTMLElement, x: number, y: number) {
  const bounds = element.getBoundingClientRect()
  const { innerWidth, innerHeight } = element.ownerDocument.defaultView!
  element.style.left = `${Math.max(0, Math.min(x, innerWidth - bounds.width - 4))}px`
  element.style.top = `${Math.max(0, Math.min(y, innerHeight - bounds.height - 4))}px`
}

onWindow((target) => {
  target.addEventListener('mousedown', (e) => {
    if (open && !open.contains(e.target as Node)) closeContextMenu()
  })
  target.addEventListener('keydown', (e) => {
    if (open && e.key === 'Escape') closeContextMenu()
  })
  target.addEventListener('blur', closeContextMenu)
})
