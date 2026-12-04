export type MenuItem = { label: string; run: () => void; disabled?: boolean } | 'separator'

let open: HTMLElement | null = null

export function closeContextMenu() {
  open?.remove()
  open = null
}

export function showContextMenu(x: number, y: number, items: MenuItem[]) {
  closeContextMenu()

  const menu = document.createElement('div')
  menu.className = 'context-menu'

  for (const item of items) {
    const row = document.createElement('div')
    if (item === 'separator') {
      row.className = 'separator'
    } else {
      row.className = `item${item.disabled ? ' disabled' : ''}`
      row.textContent = item.label
      if (!item.disabled)
        row.onmousedown = (e) => {
          e.preventDefault()
          closeContextMenu()
          item.run()
        }
    }
    menu.append(row)
  }

  document.body.append(menu)
  open = menu

  // Keep it on screen.
  const bounds = menu.getBoundingClientRect()
  menu.style.left = `${Math.min(x, window.innerWidth - bounds.width - 4)}px`
  menu.style.top = `${Math.min(y, window.innerHeight - bounds.height - 4)}px`
}

window.addEventListener('mousedown', (e) => {
  if (open && !open.contains(e.target as Node)) closeContextMenu()
})
window.addEventListener('keydown', (e) => {
  if (open && e.key === 'Escape') closeContextMenu()
})
window.addEventListener('blur', closeContextMenu)
