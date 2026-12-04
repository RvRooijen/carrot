// A one-field dialog; Electron has no window.prompt.
export function askText(title: string, value: string, select?: [number, number]): Promise<string | null> {
  return new Promise((resolve) => {
    const overlay = document.createElement('div')
    overlay.className = 'dialog-overlay'
    overlay.innerHTML = `
      <form class="dialog small" autocomplete="off">
        <div class="dialog-title"></div>
        <input spellcheck="false" />
        <div class="buttons">
          <button type="submit" class="primary">OK</button>
          <button type="button" class="cancel">Cancel</button>
        </div>
      </form>`

    const form = overlay.querySelector('form')!
    const input = form.querySelector('input')!
    form.querySelector('.dialog-title')!.textContent = title
    input.value = value

    const close = (result: string | null) => {
      overlay.remove()
      resolve(result)
    }

    form.onsubmit = (e) => {
      e.preventDefault()
      close(input.value.trim() || null)
    }
    form.querySelector<HTMLButtonElement>('.cancel')!.onclick = () => close(null)
    overlay.onkeydown = (e) => {
      if (e.key === 'Escape') close(null)
    }

    document.body.append(overlay)
    input.focus()
    input.setSelectionRange(...(select ?? [0, value.length]))
  })
}
