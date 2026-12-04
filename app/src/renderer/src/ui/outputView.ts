// Process output in a panel page. Compiler messages like `File.cs(12,5): error CS1002: ...` become links.

const maxLines = 5000
const location = /^\s*(.+?\.\w+)\((\d+),(\d+)\): (error|warning) /
const ansi = /\x1b\[[0-9;]*[A-Za-z]/g

export class OutputView {
  private pending = ''

  constructor(
    private readonly element: HTMLElement,
    private readonly onNavigate: (path: string, line: number, column: number) => void
  ) {}

  clear() {
    this.pending = ''
    this.element.replaceChildren()
  }

  append(text: string) {
    const stickToBottom = this.element.scrollHeight - this.element.scrollTop - this.element.clientHeight < 20
    const lines = (this.pending + text.replace(ansi, '')).split(/\r?\n/)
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
    element.textContent = line

    const match = location.exec(line)
    if (match) {
      const [, path, row, column, severity] = match
      element.className = `link ${severity}`
      element.onclick = () => this.onNavigate(path, Number(row), Number(column))
    }
    return element
  }
}
