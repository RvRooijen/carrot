import type { CodeValue } from './razorHtml'

// The lists a component has written out in its code, for the preview to draw a @foreach over them:
//   static readonly RailItem[] Items = [new("🌳", "Objectenboom", "objectenboom"), new("📄", "Documenten", null)];
// An item is its text, or what its members are by name. Of an argument that is given by its place the name comes from
// the record or constructor of the type, when that is in the same code.

export function codeLists(code: string) {
  const found = new Map<string, CodeValue[] | null>()
  return (name: string) => {
    if (!found.has(name)) found.set(name, /^\w+$/.test(name) ? listOf(code, name) : null)
    return found.get(name)!
  }
}

const opening = /(?:\[|new\s*(?:[\w.]+\s*(?:<[^>;(){}]*>)?)?\s*(?:\[\s*\]|\(\s*\))?\s*\{)/y

function listOf(code: string, name: string): CodeValue[] | null {
  const declaration = new RegExp(String.raw`\b${name}\s*(?:\{\s*get;[^}]*\}\s*)?=>?\s*`, 'g')
  for (let match = declaration.exec(code); match; match = declaration.exec(code)) {
    opening.lastIndex = match.index + match[0].length
    const open = opening.exec(code)
    if (!open) continue
    const before = code.slice(Math.max(0, match.index - 200), match.index)
    const type = /new\s*([\w.]+)\s*<([\w.]+)\??>/.exec(open[0])?.[2] ?? /new\s*([\w.]+)\s*\[/.exec(open[0])?.[1] ?? /([\w.]+)\??\s*(?:\[\s*\]|>)\s*\??\s*$/.exec(before)?.[1] ?? null
    const items = parts(code, opening.lastIndex - 1).map((part) => valueOf(code, part, type))
    if (items.every((item) => item !== undefined)) return items as CodeValue[]
  }
  return null
}

function skipString(code: string, index: number) {
  const quote = code[index]
  for (let i = index + 1; i < code.length; i++) {
    if (code[i] === '\\') i++
    else if (code[i] === quote) return i + 1
  }
  return code.length
}

const closers: Record<string, string> = { '(': ')', '[': ']', '{': '}' }

// What is between the commas of the brackets that open at index.
function parts(code: string, index: number) {
  const found: string[] = []
  const open: string[] = []
  let start = index + 1
  for (let i = index; i < code.length; i++) {
    const char = code[i]
    if (char === '"' || char === "'") i = skipString(code, i) - 1
    else if (code.startsWith('//', i)) {
      const end = code.indexOf('\n', i)
      // A comment is not part of the item after it.
      if (!code.slice(start, i).trim()) start = end < 0 ? code.length : end
      i = end < 0 ? code.length : end
    } else if (closers[char]) open.push(closers[char])
    else if (char === open.at(-1)) {
      open.pop()
      if (open.length === 0) {
        if (code.slice(start, i).trim()) found.push(code.slice(start, i).trim())
        return found
      }
    } else if (char === ',' && open.length === 1) {
      found.push(code.slice(start, i).trim())
      start = i + 1
    }
  }
  return found
}

function withoutComments(text: string) {
  return text.replace(/^(?:\s*\/\/[^\n]*\n)+/, '').trim()
}

// undefined: not something that can be read from the code.
function valueOf(code: string, source: string, type: string | null): CodeValue | undefined {
  const text = withoutComments(source)
  if (text === 'null') return null
  if (/^(?:-?\d+(?:\.\d+)?[mdfL]?|true|false)$/.test(text)) return text.replace(/[mdfL]$/, '')
  if (/^"(?:[^"\\]|\\.)*"$/.test(text)) return text.slice(1, -1).replace(/\\(.)/g, (_, char) => ({ n: '\n', t: '\t' })[char as string] ?? char)
  if (/^'(?:[^'\\]|\\.)'$/.test(text)) return text.slice(1, -1).replace(/^\\/, '')
  // A value of an enum is its name.
  if (/^[A-Z]\w*(?:\.\w+)+$/.test(text)) return text.split('.').pop()!
  if (text[0] === '[') {
    const items = parts(text, 0).map((part) => valueOf(code, part, null))
    return items.every((item) => item !== undefined) ? (items as CodeValue[]) : undefined
  }

  const created = /^new\s*([\w.]+)?\s*(?:<[^>(){}]*>)?\s*(?=[({])/.exec(text)
  if (!created) return undefined
  const members: { [name: string]: CodeValue } = {}
  const set = (name: string, value: CodeValue | undefined) => {
    if (value !== undefined) members[name] = value
  }
  let index = created[0].length
  if (text[index] === '(') {
    const given = parts(text, index)
    const names = parametersOf(code, created[1]?.split('.').pop() ?? type?.split('.').pop() ?? null)
    given.forEach((argument, place) => {
      const named = /^(\w+)\s*:\s*(?!:)([\s\S]+)$/.exec(argument)
      const name = named?.[1] ?? names[place]
      // A property is named after the parameter of the constructor that fills it.
      if (name) for (const member of new Set([name, name[0].toUpperCase() + name.slice(1)])) set(member, valueOf(code, named?.[2] ?? argument, null))
    })
    index = closeOf(text, index)
    index += /\s*/.exec(text.slice(index))![0].length
  }
  if (text[index] === '{') {
    for (const part of parts(text, index)) {
      const assigned = /^(\w+)\s*=\s*([\s\S]+)$/.exec(withoutComments(part))
      if (!assigned) return undefined
      set(assigned[1], valueOf(code, assigned[2], null))
    }
  }
  return members
}

function closeOf(text: string, index: number) {
  let depth = 0
  for (let i = index; i < text.length; i++) {
    if (text[i] === '"' || text[i] === "'") i = skipString(text, i) - 1
    else if (closers[text[i]]) depth++
    else if (')]}'.includes(text[i]) && --depth === 0) return i + 1
  }
  return text.length
}

function parametersOf(code: string, type: string | null) {
  if (!type) return []
  const header = new RegExp(String.raw`\b(?:record(?:\s+(?:class|struct))?|class|struct|public|internal)\s+${type}\s*(?:<[^>(){}]*>)?\s*\(`).exec(code)
  if (!header) return []
  return parts(code, header.index + header[0].length - 1).map((parameter) => /(\w+)\s*(?:=[\s\S]*)?$/.exec(parameter)?.[1] ?? '')
}
