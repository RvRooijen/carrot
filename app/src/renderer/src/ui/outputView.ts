import { AnsiParser, type Segment } from './ansi'

// Process output in a panel page: the processes' own colors, plus highlighting of what matters in a build or run.
// Compiler messages like `File.cs(12,5): error CS1002: ...` go to the code, URLs open in the browser.

const maxLines = 5000
const location = /^\s*(?:\[[^\]]+\]\s*)?(.+?\.\w+)\((\d+),(\d+)\): (error|warning) /
const url = /https?:\/\/[^\s"'<>)\]]+/g
const escapes = /\x1b\[[0-9;]*[A-Za-z]/g
const prefix = /^\[([^\]]+)\] /

// Whole lines that say how it went, by what they say.
const lineKinds: [RegExp, string][] = [
  [/^\s*(?:\[[^\]]+\]\s*)?(?:fail|crit): /, 'error'],
  [/^\s*(?:\[[^\]]+\]\s*)?warn: /, 'warning'],
  [/\b(?:Build FAILED|Unhandled exception|error [A-Z]+\d+:)/, 'error'],
  [/\bwarning [A-Z]+\d+:/, 'warning'],
  [/\bBuild succeeded\b/, 'success'],
  [/^▶ /, 'step'],
  [/^✖ /, 'error'],
  [/^! /, 'warning'],
  [/^> /, 'command']
]

// Steps of a run profile get a color of their own in front of their lines.
const prefixColors = ['#5c9fd6', '#b07fd6', '#56b6c2', '#d6b656', '#6aab73', '#e0884a']

export class OutputView {
  private pending = ''
  private readonly ansi = new AnsiParser()

  constructor(
    private readonly element: HTMLElement,
    private readonly onNavigate: (path: string, line: number, column: number) => void
  ) {}

  clear() {
    this.pending = ''
    this.ansi.reset()
    this.element.replaceChildren()
  }

  append(text: string) {
    const stickToBottom = this.element.scrollHeight - this.element.scrollTop - this.element.clientHeight < 20
    const lines = (this.pending + text).split(/\r?\n/)
    this.pending = lines.pop()!

    for (const line of lines) this.element.append(this.lineElement(line))
    while (this.element.childElementCount > maxLines) this.element.firstElementChild!.remove()

    if (stickToBottom) this.element.scrollTop = this.element.scrollHeight
  }

  // Whatever is left without a newline when the process ends.
  flush() {
    if (this.pending) this.append('\n')
  }

  private lineElement(line: string) {
    const element = document.createElement('div')
    const plain = line.replace(escapes, '')

    const kind = lineKinds.find(([pattern]) => pattern.test(plain))?.[1]
    if (kind) element.className = kind

    let rest = line
    const named = prefix.exec(plain)
    if (named) {
      const tag = document.createElement('span')
      tag.className = 'prefix'
      tag.style.color = prefixColors[hash(named[1]) % prefixColors.length]
      tag.textContent = named[0]
      element.append(tag)
      rest = line.slice(line.indexOf(named[0]) + named[0].length)
    }

    for (const segment of this.ansi.parse(rest)) element.append(...this.render(segment))

    const at = location.exec(plain)
    if (at) {
      const [, path, row, column] = at
      element.classList.add('link')
      element.onclick = () => this.onNavigate(path, Number(row), Number(column))
    }
    return element
  }

  // One styled run of text, with URLs in it as links.
  private render({ text, style }: Segment): Node[] {
    const nodes: Node[] = []
    let last = 0
    for (const match of text.matchAll(url)) {
      if (match.index! > last) nodes.push(document.createTextNode(text.slice(last, match.index)))
      const link = document.createElement('a')
      link.className = 'url'
      link.textContent = match[0]
      link.onclick = (e) => {
        e.preventDefault()
        e.stopPropagation()
        window.ide.openExternal(match[0])
      }
      nodes.push(link)
      last = match.index! + match[0].length
    }
    if (last < text.length) nodes.push(document.createTextNode(text.slice(last)))

    if (!style.fg && !style.bg && !style.bold && !style.dim && !style.italic && !style.underline) return nodes

    const span = document.createElement('span')
    if (style.fg) span.style.color = style.fg
    if (style.bg) span.style.backgroundColor = style.bg
    if (style.bold) span.style.fontWeight = '600'
    if (style.dim) span.style.opacity = '0.65'
    if (style.italic) span.style.fontStyle = 'italic'
    if (style.underline) span.style.textDecoration = 'underline'
    span.append(...nodes)
    return [span]
  }
}

function hash(text: string) {
  let value = 0
  for (const char of text) value = (value * 31 + char.charCodeAt(0)) >>> 0
  return value
}
