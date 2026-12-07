import { monaco } from '../editor'
import { rpc } from '../rpc'
import { activeWindow } from '../windows'
import { fileIcon } from './icons'
import type { Usage } from '../../../shared/protocol'

// Ctrl+Shift+F: text through every file of the solution, with the results in the popup itself and a preview of
// the selected one. Searching starts at two characters; at most `shown` rows are drawn until asked for all,
// and the old rows stay until new ones are there, so typing does not stall. The options are remembered.

const optionsKey = 'find.options'
const shown = 200
const previewLines = 4
let open: HTMLElement | null = null

export function showFind(initial: string, onNavigate: (match: Usage) => void) {
  if (open) {
    open.querySelector('input')?.focus()
    return
  }

  const options: { matchCase: boolean; wholeWord: boolean; regex: boolean } = {
    matchCase: false,
    wholeWord: false,
    regex: false,
    ...JSON.parse(localStorage.getItem(optionsKey) ?? '{}')
  }

  const overlay = document.createElement('div')
  overlay.className = 'search-overlay'
  overlay.innerHTML = `
    <div class="search find">
      <div class="find-row">
        <input spellcheck="false" placeholder="Find in files" />
        <button type="button" data-option="matchCase" title="Match case">Aa</button>
        <button type="button" data-option="wholeWord" title="Whole word">W</button>
        <button type="button" data-option="regex" title="Regular expression">.*</button>
      </div>
      <div class="find-status"></div>
      <div class="find-results"></div>
      <pre class="find-preview"></pre>
    </div>`

  const input = overlay.querySelector('input')!
  const status = overlay.querySelector<HTMLElement>('.find-status')!
  const list = overlay.querySelector<HTMLElement>('.find-results')!
  const preview = overlay.querySelector<HTMLElement>('.find-preview')!
  input.value = initial

  let matches: Usage[] = []
  let selected = 0
  let timer: number | undefined
  let run = 0
  const texts = new Map<string, Promise<string>>()

  async function search() {
    const current = ++run
    const query = input.value
    if (query.length < 2 && !options.regex) {
      status.textContent = query ? 'Type at least two characters, or press Enter' : ''
      return
    }
    await searchNow(query, current)
  }

  async function searchNow(query: string, current = ++run) {
    status.textContent = 'Searching...'
    const result = await rpc('findInFiles', { query, ...options })
    if (current !== run) return
    if (result.message) {
      status.textContent = result.message
      return
    }

    matches = result.matches
    const files = new Set(matches.map((m) => m.path)).size
    status.textContent = `${matches.length}${result.truncated ? '+' : ''} matches in ${files} file${files === 1 ? '' : 's'}`
    render(Math.min(matches.length, shown))
    select(0)
  }

  function render(count: number) {
    const rows: HTMLElement[] = matches.slice(0, count).map((match, index) => {
      const name = match.path.split(/[\\/]/).pop()!
      const row = document.createElement('div')
      row.className = 'find-result'
      row.innerHTML = `<span class="icon">${fileIcon(name)}</span><span class="code"></span><span class="where"></span>`

      const indent = match.lineText.length - match.lineText.trimStart().length
      const text = match.lineText.trim()
      const start = match.column - indent
      const mark = document.createElement('mark')
      mark.textContent = text.slice(start, start + match.length)
      row.querySelector('.code')!.append(text.slice(0, start), mark, text.slice(start + match.length))
      row.querySelector('.where')!.textContent = `${name}:${match.line}`
      row.title = match.path

      row.onmouseenter = () => select(index, false)
      row.onmousedown = (e) => {
        e.preventDefault()
        choose(match)
      }
      return row
    })

    if (count < matches.length) {
      const more = document.createElement('div')
      more.className = 'find-more'
      more.textContent = `Show all ${matches.length}`
      more.onmousedown = (e) => {
        e.preventDefault()
        render(matches.length)
        select(selected)
      }
      rows.push(more)
    }
    list.replaceChildren(...rows)
  }

  async function select(index: number, scroll = true) {
    if (!matches.length) {
      preview.replaceChildren()
      return
    }
    selected = Math.max(0, Math.min(index, list.querySelectorAll('.find-result').length - 1))
    list.querySelectorAll('.find-result').forEach((row, i) => row.classList.toggle('selected', i === selected))
    if (scroll) list.querySelectorAll('.find-result')[selected]?.scrollIntoView({ block: 'nearest' })
    await showPreview(matches[selected])
  }

  // A few lines around the match, colored like the editor.
  async function showPreview(match: Usage) {
    if (!texts.has(match.path)) texts.set(match.path, rpc('getDocumentText', { path: match.path }))
    const lines = (await texts.get(match.path)!).split(/\r?\n/)
    if (matches[selected] !== match) return

    const from = Math.max(0, match.line - 1 - previewLines)
    const to = Math.min(lines.length, match.line + previewLines)
    const language = match.path.toLowerCase().endsWith('.cs') ? 'csharp' : 'plaintext'
    const html = await Promise.all(lines.slice(from, to).map((line) => monaco.editor.colorize(line || ' ', language, {})))
    if (matches[selected] !== match) return

    preview.replaceChildren(
      ...html.map((line, i) => {
        const row = document.createElement('div')
        row.innerHTML = line
        if (from + i === match.line - 1) row.className = 'find-preview-line'
        return row
      })
    )
  }

  function choose(match: Usage) {
    close()
    onNavigate(match)
  }

  // timer is set while a search is waiting to start.
  const schedule = () => {
    window.clearTimeout(timer)
    timer = window.setTimeout(() => {
      timer = undefined
      search()
    }, 200)
  }

  for (const button of overlay.querySelectorAll<HTMLButtonElement>('[data-option]')) {
    const option = button.dataset.option as keyof typeof options
    button.classList.toggle('on', options[option])
    button.onclick = () => {
      options[option] = !options[option]
      button.classList.toggle('on', options[option])
      localStorage.setItem(optionsKey, JSON.stringify(options))
      input.focus()
      schedule()
    }
  }

  function close() {
    window.clearTimeout(timer)
    run++
    overlay.remove()
    open = null
  }

  input.oninput = schedule
  input.onkeydown = async (e) => {
    if (e.key === 'Escape') close()
    else if (e.key === 'ArrowDown') select(selected + 1)
    else if (e.key === 'ArrowUp') select(selected - 1)
    else if (e.key === 'Enter') {
      // Enter with nothing found yet searches now, also a single character.
      if (!matches.length || timer) {
        window.clearTimeout(timer)
        timer = undefined
        await searchNow(input.value)
      } else if (matches[selected]) choose(matches[selected])
    } else return
    e.preventDefault()
  }
  overlay.onmousedown = (e) => {
    if (e.target === overlay) close()
  }

  activeWindow().document.body.append(overlay)
  open = overlay
  input.focus()
  input.select()
  if (initial) schedule()
}
