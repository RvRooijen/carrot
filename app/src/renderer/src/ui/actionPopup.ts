import type { ActionInfo } from '../../../shared/protocol'

let current: HTMLElement | null = null

export function closeActionPopup() {
  current?.remove()
  current = null
}

// Resolves with the chosen action, or null when dismissed.
export function showActionPopup(
  x: number,
  y: number,
  title: string,
  actions: ActionInfo[]
): Promise<ActionInfo | null> {
  closeActionPopup()

  return new Promise((resolve) => {
    const popup = document.createElement('div')
    popup.className = 'action-popup'
    popup.tabIndex = -1
    popup.style.left = `${x}px`
    popup.style.top = `${y}px`

    const header = document.createElement('div')
    header.className = 'header'
    header.textContent = title
    popup.append(header)

    let selected = 0
    const items = actions.map((action, index) => {
      const item = document.createElement('div')
      item.className = 'item'
      item.textContent = action.title
      if (action.detail) {
        const detail = document.createElement('span')
        detail.className = 'detail'
        detail.textContent = action.detail
        item.append(detail)
      }
      item.onmouseenter = () => select(index)
      item.onmousedown = (e) => {
        e.preventDefault()
        finish(action)
      }
      popup.append(item)
      return item
    })

    if (actions.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'empty'
      empty.textContent = 'No actions for this symbol'
      popup.append(empty)
    }

    function select(index: number) {
      selected = index
      items.forEach((item, i) => item.classList.toggle('selected', i === index))
    }

    function finish(action: ActionInfo | null) {
      popup.removeEventListener('focusout', onBlur)
      closeActionPopup()
      resolve(action)
    }

    function onBlur() {
      finish(null)
    }

    popup.onkeydown = (e) => {
      e.preventDefault()
      e.stopPropagation()

      if (e.key === 'Escape') finish(null)
      else if (e.key === 'ArrowDown' && items.length) select((selected + 1) % items.length)
      else if (e.key === 'ArrowUp' && items.length) select((selected - 1 + items.length) % items.length)
      else if (e.key === 'Enter') finish(actions[selected] ?? null)
    }

    popup.addEventListener('focusout', onBlur)

    select(0)
    document.body.append(popup)
    current = popup
    popup.focus()
  })
}
