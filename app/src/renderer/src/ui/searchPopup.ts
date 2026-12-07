import { activeWindow } from '../windows'
import type { SearchResult } from '../../../shared/protocol'

export interface SearchOptions {
  search: (query: string) => Promise<SearchResult[]>
  // line: from a `:12` after the name.
  onChoose: (result: SearchResult, line?: number) => void
}

// `OrderService.cs:12` is a search for OrderService.cs that goes to line 12. A bare `:` while typing it is left out too.
function parse(value: string) {
  const match = /^(.*?):(\d*)$/.exec(value)
  return match ? { query: match[1], line: match[2] ? Number(match[2]) : undefined } : { query: value, line: undefined }
}

let open: HTMLElement | null = null

// Ctrl+T: type to search files, types and members; Tab completes the selected name, Enter goes there.
export function showSearch(options: SearchOptions) {
  if (open) {
    open.querySelector('input')?.focus()
    return
  }

  const overlay = document.createElement('div')
  overlay.className = 'search-overlay'
  overlay.innerHTML = `
    <div class="search">
      <input spellcheck="false" placeholder="Search files, types and members (name:line goes to a line)" />
      <div class="search-results"></div>
    </div>`

  const input = overlay.querySelector('input')!
  const list = overlay.querySelector<HTMLElement>('.search-results')!

  let results: SearchResult[] = []
  let selected = 0
  let run = 0
  let timer: number | undefined

  function render() {
    list.replaceChildren(
      ...results.map((result, index) => {
        const row = document.createElement('div')
        row.className = `search-result${index === selected ? ' selected' : ''}`
        row.innerHTML = `<span class="kind kind-${result.kind}"></span><span class="name"></span><span class="detail"></span>`
        row.querySelector('.kind')!.textContent = result.kind
        row.querySelector('.name')!.textContent = result.name
        row.querySelector('.detail')!.textContent = result.detail
        row.onmouseenter = () => select(index)
        row.onmousedown = (e) => {
          e.preventDefault()
          choose(result)
        }
        return row
      })
    )
  }

  function select(index: number) {
    selected = index
    list.querySelectorAll('.search-result').forEach((row, i) => row.classList.toggle('selected', i === index))
    list.children[index]?.scrollIntoView({ block: 'nearest' })
  }

  async function search() {
    const current = ++run
    const found = await options.search(parse(input.value).query)
    if (current !== run) return
    results = found
    selected = 0
    render()
  }

  function close() {
    window.clearTimeout(timer)
    overlay.remove()
    open = null
  }

  function choose(result: SearchResult) {
    const { line } = parse(input.value)
    close()
    options.onChoose(result, line)
  }

  // The selected result's name in the field, keeping a line number that was typed already.
  function complete() {
    const result = results[selected]
    if (!result) return
    const { line } = parse(input.value)
    input.value = line === undefined ? result.name : `${result.name}:${line}`
    input.setSelectionRange(input.value.length, input.value.length)
    window.clearTimeout(timer)
    search()
  }

  input.oninput = () => {
    window.clearTimeout(timer)
    timer = window.setTimeout(search, 60)
  }

  input.onkeydown = (e) => {
    if (e.key === 'Escape') close()
    else if (e.key === 'ArrowDown' && results.length) select((selected + 1) % results.length)
    else if (e.key === 'ArrowUp' && results.length) select((selected - 1 + results.length) % results.length)
    else if (e.key === 'Enter' && results[selected]) choose(results[selected])
    else if (e.key === 'Tab') complete()
    else return
    e.preventDefault()
  }

  overlay.onmousedown = (e) => {
    if (e.target === overlay) close()
  }

  activeWindow().document.body.append(overlay)
  open = overlay
  input.focus()
}
