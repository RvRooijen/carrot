import { page, show, tabLabel } from './bottomPanel'
import { fileIcon } from './icons'
import type { Usage, UsagesResult } from '../../../shared/protocol'

// The Usages page: places in the code grouped by file, the match marked in each line.

export function showUsages(result: UsagesResult, onNavigate: (usage: Usage) => void) {
  showResults('usages', `Usages of ${result.symbolName}: ${result.usages.length}`, result.usages, onNavigate)
}

export function showResults(tab: 'usages', heading: string, results: Usage[], onNavigate: (usage: Usage) => void) {
  const element = page(tab).querySelector<HTMLElement>('.usages')!
  tabLabel(tab).querySelector<HTMLElement>('.count')!.textContent = String(results.length)

  const header = document.createElement('div')
  header.className = 'usages-header'
  header.textContent = heading

  const groups = new Map<string, Usage[]>()
  for (const usage of results) groups.set(usage.path, [...(groups.get(usage.path) ?? []), usage])

  const rows: HTMLElement[] = [header]
  for (const [path, usages] of groups) {
    const name = path.split(/[\\/]/).pop()!
    const file = document.createElement('div')
    file.className = 'usage-file'
    file.innerHTML = `<span class="icon">${fileIcon(name)}</span><span class="name"></span><span class="directory"></span><span class="count"></span>`
    file.querySelector('.name')!.textContent = name
    file.querySelector('.directory')!.textContent = path.slice(0, path.length - name.length - 1)
    file.querySelector('.count')!.textContent = String(usages.length)
    rows.push(file)

    for (const usage of usages) rows.push(usageRow(usage, onNavigate))
  }

  element.replaceChildren(...rows)
  element.scrollTop = 0
  show(tab)
}

function usageRow(usage: Usage, onNavigate: (usage: Usage) => void) {
  const row = document.createElement('div')
  row.className = `usage${usage.isDefinition ? ' definition' : ''}`
  row.title = usage.isDefinition ? 'Declaration' : ''

  const indent = usage.lineText.length - usage.lineText.trimStart().length
  const text = usage.lineText.trim()
  const start = usage.column - indent

  const line = document.createElement('span')
  line.className = 'line'
  line.textContent = String(usage.line)

  const code = document.createElement('span')
  code.className = 'code'
  const mark = document.createElement('mark')
  mark.textContent = text.slice(start, start + usage.length)
  code.append(text.slice(0, start), mark, text.slice(start + usage.length))

  row.append(line, code)
  row.onclick = () => onNavigate(usage)
  return row
}
