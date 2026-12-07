import { activeWindow, windowOf } from '../windows'
import type { ActionInfo, ChangeProposal } from '../../../shared/protocol'

let current: HTMLElement | null = null

export function closeActionPopup() {
  current?.remove()
  current = null
}

// Resolves with the chosen action, or null when dismissed. With preview, the selected action's change shows
// beside the menu, for the actions it gives one for.
export function showActionPopup(
  x: number,
  y: number,
  title: string,
  actions: ActionInfo[],
  preview?: (action: ActionInfo) => Promise<ChangeProposal> | null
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

    const side = document.createElement('div')
    side.className = 'action-preview'
    side.hidden = true
    popup.append(side)

    // Waits a moment, so arrowing through the list does not work out every action on the way.
    let shown = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    function showPreview(action: ActionInfo) {
      const asked = ++shown
      clearTimeout(timer)
      if (!preview) return
      timer = setTimeout(async () => {
        const request = preview(action)
        if (!request) {
          side.hidden = true
          return
        }
        const proposal = await request.catch(() => null)
        if (asked !== shown || !current) return
        if (!proposal?.success) {
          side.hidden = true
          return
        }
        renderPreview(side, proposal)
        side.hidden = false
        side.classList.remove('left')
        if (side.getBoundingClientRect().right > windowOf(side).innerWidth) side.classList.add('left')
      }, 120)
    }

    function select(index: number) {
      selected = index
      items.forEach((item, i) => item.classList.toggle('selected', i === index))
      if (actions[index]) showPreview(actions[index])
    }

    function finish(action: ActionInfo | null) {
      clearTimeout(timer)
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
    activeWindow().document.body.append(popup)
    current = popup
    popup.focus()
  })
}

// The lines that change per file, with the file names when it is more than one.
function renderPreview(side: HTMLElement, proposal: ChangeProposal) {
  side.replaceChildren()
  const name = (path: string) => path.split(/[\\/]/).pop()!
  const several = proposal.changes.length + proposal.newFiles.length + proposal.deletedFiles.length > 1

  const heading = (text: string) => {
    if (!several) return
    const element = document.createElement('div')
    element.className = 'file'
    element.textContent = text
    side.append(element)
  }
  const line = (kind: string, text: string) => {
    const row = document.createElement('div')
    row.className = `diff-line ${kind}`
    row.textContent = text.replace(/\t/g, '    ')
    side.append(row)
  }

  for (const change of proposal.changes) {
    heading(name(change.path))
    for (const l of change.lines) {
      line({ ' ': 'same', '-': 'removed', '+': 'added', '~': 'skipped' }[l.kind], l.kind === '~' ? '⋯' : `${l.kind} ${l.text}`)
    }
  }
  for (const file of proposal.newFiles) {
    heading(`New  ${name(file.path)}`)
    for (const l of file.text.replace(/\s+$/, '').split(/\r?\n/)) line('added', `+ ${l}`)
  }
  for (const path of proposal.deletedFiles) heading(`Deleted  ${name(path)}`)
}
