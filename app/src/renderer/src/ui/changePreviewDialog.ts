import { monaco } from '../editor'
import type { ChangeProposal, Choice, SafeDeleteChoices, Usage } from '../../../shared/protocol'

// Before a change across files goes in: what goes, what still uses it, what could go along, the new files whole
// and per changed file the lines that change. Lines with a place in the code can be clicked to go there in the
// editor behind the dialog. Ticking a suggestion asks for a new proposal with it. Resolves with the proposal to
// apply, or null.

export interface ChangePreviewOptions {
  onNavigate: (place: Usage) => void | Promise<void>
  // For proposals with choices: the proposal again with these choices.
  repropose?: (choices: SafeDeleteChoices) => Promise<ChangeProposal>
}

export function showChangePreview(title: string, initial: ChangeProposal, options: ChangePreviewOptions): Promise<ChangeProposal | null> {
  return new Promise((resolve) => {
    let proposal = initial

    const overlay = document.createElement('div')
    overlay.className = 'dialog-overlay light'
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
    const files = form.querySelector<HTMLElement>('.change-files')!
    const note = form.querySelector<HTMLElement>('.note')!
    const applyButton = form.querySelector<HTMLButtonElement>('.primary')!
    form.querySelector('.dialog-title')!.textContent = title
    const name = (path: string) => path.split(/[\\/]/).pop()!

    function render() {
      note.textContent = proposal.message ?? ''
      files.replaceChildren()

      if (proposal.removed?.length) files.append(places('Will be removed', proposal.removed, 'removed'))
      if (proposal.lines?.length) files.append(choices('Lines that use it, removed along', proposal.lines, 'line'))
      if (proposal.usages.length) {
        const section = places(`Still used in ${proposal.usages.length} place${proposal.usages.length === 1 ? '' : 's'}, will break`, proposal.usages, 'removed')
        section.classList.add('warning')
        files.append(section)
      }
      if (proposal.suggestions?.length) files.append(choices('Unused after this, delete along', proposal.suggestions, 'member'))
      if (proposal.emptyFiles?.length) files.append(emptyFiles())

      for (const path of proposal.deletedFiles) files.append(section$(`Deleted  ${name(path)}`, path))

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
    }

    // A list of places, each going there in the editor when clicked.
    function places(heading: string, list: Usage[], kind: string) {
      const section = section$(heading, '')
      const rows = document.createElement('div')
      rows.className = 'change-diff'
      for (const place of list) {
        const row = document.createElement('div')
        row.className = `diff-line ${kind} place`
        row.textContent = `${name(place.path)}:${place.line}  ${place.lineText.trim()}`
        row.title = 'Go there'
        row.onclick = () => go(place)
        rows.append(row)
      }
      section.append(rows)
      return section
    }

    // Ticked ones go along; changing one asks for the proposal again.
    function choices(heading: string, list: Choice[], kind: string) {
      const section = section$(heading, '')
      const rows = document.createElement('div')
      rows.className = 'change-diff'
      for (const choice of list) {
        const row = document.createElement('label')
        row.className = 'suggestion'
        row.innerHTML = `<input type="checkbox" /><span class="label"></span><span class="where"></span>`
        row.querySelector('.label')!.textContent = choice.label
        const where = row.querySelector<HTMLElement>('.where')!
        where.textContent = `${name(choice.location.path)}:${choice.location.line}`
        where.onclick = (e) => {
          e.preventDefault()
          go(choice.location)
        }
        const box = row.querySelector('input')!
        box.checked = choice.included
        box.dataset.kind = kind
        box.dataset.id = choice.id
        box.onchange = toggle
        rows.append(row)
      }
      section.append(rows)
      return section
    }

    function emptyFiles() {
      const section = section$('Files left empty', '')
      const row = document.createElement('label')
      row.className = 'suggestion'
      row.innerHTML = `<input type="checkbox" class="empty-files" /><span class="label"></span>`
      row.querySelector('.label')!.textContent = `Remove empty files: ${proposal.emptyFiles!.map(name).join(', ')}`
      const box = row.querySelector('input')!
      box.checked = proposal.removeEmptyFiles
      box.onchange = toggle
      section.append(row)
      return section
    }

    // Going there moves the editor behind; the keyboard stays with the dialog.
    async function go(place: Usage) {
      await options.onNavigate(place)
      applyButton.focus()
    }

    let asking = 0
    async function toggle() {
      if (!options.repropose) return
      const boxes = [...files.querySelectorAll<HTMLInputElement>('.suggestion input[data-id]')]
      const choices: SafeDeleteChoices = {
        alsoDelete: boxes.filter((b) => b.dataset.kind === 'member' && b.checked).map((b) => b.dataset.id!),
        keep: boxes.filter((b) => b.dataset.kind === 'line' && !b.checked).map((b) => b.dataset.id!),
        removeEmptyFiles: files.querySelector<HTMLInputElement>('.empty-files')?.checked ?? proposal.removeEmptyFiles
      }
      const current = ++asking
      applyButton.disabled = true
      const next = await options.repropose(choices)
      if (current !== asking) return
      applyButton.disabled = false
      if (next.success) proposal = next
      else note.textContent = next.message ?? ''
      render()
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
      asking++
      overlay.remove()
      resolve(apply ? proposal : null)
    }
    form.onsubmit = (e) => {
      e.preventDefault()
      if (!applyButton.disabled) close(true)
    }
    form.querySelector<HTMLButtonElement>('.cancel')!.onclick = () => close(false)
    overlay.onkeydown = (e) => {
      if (e.key === 'Escape') close(false)
    }

    render()
    document.body.append(overlay)
    applyButton.focus()
  })
}
