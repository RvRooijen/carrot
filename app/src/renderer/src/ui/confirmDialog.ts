import { openModal } from './modal'

// A question with OK and Cancel; Enter confirms, Escape cancels.
export function confirmModal(title: string, message: string, okLabel = 'OK'): Promise<boolean> {
  return new Promise((resolve) => {
    const modal = openModal({
      title,
      className: 'small',
      form: true,
      body: `
        <p class="confirm-message"></p>
        <div class="buttons">
          <button type="submit" class="primary"></button>
          <button type="button" class="cancel">Cancel</button>
        </div>`,
      onCancel: () => close(false)
    })

    const form = modal.element as HTMLFormElement
    const ok = form.querySelector<HTMLButtonElement>('.primary')!
    form.querySelector('.confirm-message')!.textContent = message
    ok.textContent = okLabel

    function close(result: boolean) {
      modal.close()
      resolve(result)
    }

    form.onsubmit = (e) => {
      e.preventDefault()
      close(true)
    }
    form.querySelector<HTMLButtonElement>('.cancel')!.onclick = () => close(false)
    ok.focus()
  })
}
