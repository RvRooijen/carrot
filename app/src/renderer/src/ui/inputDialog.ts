import { openModal } from './modal'

// A one-field dialog; Electron has no window.prompt.
export function askText(title: string, value: string, select?: [number, number]): Promise<string | null> {
  return new Promise((resolve) => {
    const modal = openModal({
      title,
      className: 'small',
      form: true,
      body: `
        <input spellcheck="false" />
        <div class="buttons">
          <button type="submit" class="primary">OK</button>
          <button type="button" class="cancel">Cancel</button>
        </div>`,
      onCancel: () => close(null)
    })

    const form = modal.element as HTMLFormElement
    const input = form.querySelector('input')!
    input.value = value

    function close(result: string | null) {
      modal.close()
      resolve(result)
    }

    form.onsubmit = (e) => {
      e.preventDefault()
      close(input.value.trim() || null)
    }
    form.querySelector<HTMLButtonElement>('.cancel')!.onclick = () => close(null)

    input.focus()
    input.setSelectionRange(...(select ?? [0, value.length]))
  })
}
