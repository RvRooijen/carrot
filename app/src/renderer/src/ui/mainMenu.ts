import { showContextMenu, type MenuItem } from './contextMenu'
import { icons } from './icons'

// The hamburger menu at the top left.
export function initMainMenu(items: MenuItem[]) {
  const button = document.getElementById('main-menu') as HTMLButtonElement
  button.innerHTML = icons.menu
  button.onclick = () => {
    const bounds = button.getBoundingClientRect()
    showContextMenu(bounds.left, bounds.bottom + 2, items)
  }
}
