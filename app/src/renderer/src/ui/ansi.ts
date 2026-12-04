// ANSI SGR escape codes (colors, bold, ...) to styled segments. State carries over from line to line,
// like it does in a terminal.

export interface AnsiStyle {
  fg?: string
  bg?: string
  bold?: boolean
  dim?: boolean
  italic?: boolean
  underline?: boolean
}

export interface Segment {
  text: string
  style: AnsiStyle
}

// The 16 basic colors, toned for the dark panel.
const palette = [
  '#3c3c3c', '#e06c75', '#6aab73', '#d6b656', '#5c9fd6', '#b07fd6', '#56b6c2', '#cccccc',
  '#7f7f7f', '#ff7b85', '#8fd694', '#f0d272', '#7fb8ee', '#cf9cf0', '#7fd6e0', '#ffffff'
]

const escape = /\x1b\[([0-9;]*)([A-Za-z])/g

export class AnsiParser {
  private style: AnsiStyle = {}

  reset() {
    this.style = {}
  }

  parse(line: string): Segment[] {
    const segments: Segment[] = []
    let last = 0

    for (const match of line.matchAll(escape)) {
      if (match.index! > last) segments.push({ text: line.slice(last, match.index), style: { ...this.style } })
      last = match.index! + match[0].length
      if (match[2] === 'm') this.apply(match[1])
    }
    if (last < line.length) segments.push({ text: line.slice(last), style: { ...this.style } })
    return segments
  }

  private apply(parameters: string) {
    const codes = parameters === '' ? [0] : parameters.split(';').map(Number)
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i]
      if (code === 0) this.style = {}
      else if (code === 1) this.style.bold = true
      else if (code === 2) this.style.dim = true
      else if (code === 3) this.style.italic = true
      else if (code === 4) this.style.underline = true
      else if (code === 22) this.style.bold = this.style.dim = false
      else if (code === 23) this.style.italic = false
      else if (code === 24) this.style.underline = false
      else if (code >= 30 && code <= 37) this.style.fg = palette[code - 30]
      else if (code >= 90 && code <= 97) this.style.fg = palette[code - 90 + 8]
      else if (code === 39) this.style.fg = undefined
      else if (code >= 40 && code <= 47) this.style.bg = palette[code - 40]
      else if (code >= 100 && code <= 107) this.style.bg = palette[code - 100 + 8]
      else if (code === 49) this.style.bg = undefined
      else if (code === 38 || code === 48) {
        const [color, used] = extended(codes, i + 1)
        if (code === 38) this.style.fg = color
        else this.style.bg = color
        i += used
      }
    }
  }
}

// 38;5;n (256 colors) or 38;2;r;g;b; returns the color and how many codes it took.
function extended(codes: number[], at: number): [string | undefined, number] {
  if (codes[at] === 5) return [color256(codes[at + 1] ?? 0), 2]
  if (codes[at] === 2) return [`rgb(${codes[at + 1] ?? 0}, ${codes[at + 2] ?? 0}, ${codes[at + 3] ?? 0})`, 4]
  return [undefined, 0]
}

function color256(n: number) {
  if (n < 16) return palette[n]
  if (n >= 232) {
    const level = 8 + (n - 232) * 10
    return `rgb(${level}, ${level}, ${level})`
  }
  const index = n - 16
  const level = (v: number) => (v === 0 ? 0 : 55 + v * 40)
  return `rgb(${level(Math.floor(index / 36))}, ${level(Math.floor(index / 6) % 6)}, ${level(index % 6)})`
}
