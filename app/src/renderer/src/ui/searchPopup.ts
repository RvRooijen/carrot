import type { SearchResult } from '../../../shared/protocol'

export interface SearchOptions {
  search: (query: string) => Promise<SearchResult[]>
  onChoose: (result: SearchResult) => void
}

let open: HTMLElement | null = null

// Ctrl+T: type to search files, types and members; Enter goes there.
export function showSearch(options: SearchOptions) {
  if (open) {
    open.querySelector('input')?.focus()
    return
  }

  const overlay = document.createElement('div')
  overlay.className = 'search-overlay'
  overlay.innerHTML = `
    <div class="search">
      <input spellcheck="false" placeholder="Search files, types and members" />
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
    const found = await options.search(input.value)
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
    close()
    options.onChoose(result)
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
    else return
    e.preventDefault()
  }

  overlay.onmousedown = (e) => {
    if (e.target === overlay) close()
  }

  document.body.append(overlay)
  open = overlay
  input.focus()
}
