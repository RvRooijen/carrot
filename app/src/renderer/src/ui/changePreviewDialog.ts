import { monaco } from '../editor'
import type { ChangeProposal } from '../../../shared/protocol'

// Before a change across files goes in: the new files whole, and per changed file the lines that change.
// Resolves true to apply.
export function showChangePreview(title: string, proposal: ChangeProposal): Promise<boolean> {
  return new Promise((resolve) => {
    const overlay = document.createElement('div')
    overlay.className = 'dialog-overlay'
    overlay.innerHTML = `
      <form class="dialog change-preview">
        <div class="dialog-title"></div>
        <div class="change-files"></div>
        <div class="note"></div>
        <div class="buttons">
          <button type="submit" class="primary">Apply</button>
          <button type="button" class="cancel">Cancel</button>
        </div>
      </form>`

    const form = overlay.querySelector('form')!
    form.querySelector('.dialog-title')!.textContent = title
    form.querySelector('.note')!.textContent = proposal.message ?? ''
    const files = form.querySelector<HTMLElement>('.change-files')!
    const name = (path: string) => path.split(/[\\/]/).pop()!

    for (const file of proposal.newFiles) {
      const section = section$(`New  ${name(file.path)}`, file.path)
      const code = document.createElement('pre')
      code.className = 'change-code'
      monaco.editor.colorize(file.text.replace(/\s+$/, ''), 'csharp', {}).then((html) => (code.innerHTML = html))
      section.append(code)
      files.append(section)
    }

    for (const change of proposal.changes) {
      const section = section$(`Changed  ${name(change.path)}`, change.path)
      const code = document.createElement('div')
      code.className = 'change-diff'
      for (const line of change.lines) {
        const row = document.createElement('div')
        row.className = `diff-line ${{ ' ': 'same', '-': 'removed', '+': 'added', '~': 'skipped' }[line.kind]}`
        row.textContent = line.kind === '~' ? '⋯' : `${line.kind} ${line.text.replace(/\t/g, '    ')}`
        code.append(row)
      }
      section.append(code)
      files.append(section)
    }

    function section$(heading: string, path: string) {
      const section = document.createElement('section')
      section.className = 'change-file'
      const header = document.createElement('div')
      header.className = 'change-header'
      header.textContent = heading
      header.title = path
      section.append(header)
      return section
    }

    const close = (apply: boolean) => {
      overlay.remove()
      resolve(apply)
    }
    form.onsubmit = (e) => {
      e.preventDefault()
      close(true)
    }
    form.querySelector<HTMLButtonElement>('.cancel')!.onclick = () => close(false)
    overlay.onkeydown = (e) => {
      if (e.key === 'Escape') close(false)
    }

    document.body.append(overlay)
    form.querySelector<HTMLButtonElement>('.primary')!.focus()
  })
}
