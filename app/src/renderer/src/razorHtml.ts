// Makes plain HTML of Razor, to look at without running anything. Code is left out, what is in a @foreach is there
// once, of an @if with an else or a @switch there is one branch, and an expression is its name: @order.Customer.Name becomes Name.
// A @foreach over a list that is written out in the code is there once for each item, with what the item has in the
// place of its name, and of an @if about the item the branch that is true for it.
// Every tag gets where it starts in the text as data-ide-start, so an element on the page can be found back in the file.

export const startAttribute = 'data-ide-start'
export const componentAttribute = 'data-ide-component'
export const slotAttribute = 'data-ide-slot'

// A value from the code: a text, null as in C#, a list, or what an object has by the name of its members.
export type CodeValue = string | null | CodeValue[] | { [member: string]: CodeValue }

// The most items a @foreach is drawn for.
const maxItems = 50

export interface RazorOptions {
  // In front of every data-ide-start, to tell files apart.
  prefix?: string
  // Which branch of each @if and @switch to show, by its number in the file. When it is not in here that is the last one
  // of an @if, and of a @switch the case for the parameter or else the first. The branches around the cursor are put in it.
  branches?: Map<number, number>
  cursor?: number
  // Components become a <template>, which can be anywhere in HTML, also between the rows of a table.
  componentsAsTemplates?: boolean
  // The text for an expression that is just a name, like a parameter of a component. null: its name.
  parameter?: (name: string) => string | null
  // Whether such an expression is content given to the component. It becomes a <template> with data-ide-slot.
  isSlot?: (name: string) => boolean
  // The items of a list in the code by its name, for a @foreach over it. null: not known.
  list?: (name: string) => CodeValue[] | null
}

const voidTags = ['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']

export function isVoid(tag: string) {
  return voidTags.includes(tag)
}

const directive = /(?:page|using|inject|inherits|layout|attribute|typeparam|implements|rendermode|namespace|model|addTagHelper|removeTagHelper|tagHelperPrefix|preservewhitespace)\b(?![.(\[?])[^\r\n]*/y
const flowStart = /(?:(?:if|foreach|for|while|switch|using|lock)\s*\(|await\s+(?:foreach|using)\s*\(|(?:try|do)\s*\{)/y
const flowWord = /(?:else\s+if|if|await\s+foreach|await\s+using|foreach|for|while|switch|using|lock|else|try|catch|finally|do)\b/y
const booleans = ['disabled', 'checked', 'readonly', 'required', 'selected', 'open', 'hidden', 'multiple']

export function razorToHtml(text: string, options: RazorOptions = {}) {
  const { prefix = '', branches = new Map<number, number>(), cursor = -1, componentsAsTemplates = false } = options
  let chains = 0
  // The item a @foreach is at, by the name of its variable.
  const locals = new Map<string, CodeValue>()

  const at = (pattern: RegExp, index: number) => {
    pattern.lastIndex = index
    return pattern.exec(text)
  }
  const after = (search: string, from: number) => {
    const index = text.indexOf(search, from)
    return index < 0 ? text.length : index + search.length
  }
  const isWord = (index: number) => index >= 0 && /\w/.test(text[index])
  const startsLine = (index: number) => /^[ \t\uFEFF]*$/.test(text.slice(text.lastIndexOf('\n', index - 1) + 1, index))
  const isTagStart = (index: number) => text[index] === '<' && /[a-z]/i.test(text[index + 1] ?? '')
  const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')

  function skipString(index: number) {
    const quote = text[index]
    for (let i = index + 1; i < text.length; i++) {
      if (text[i] === '\\') i++
      else if (text[i] === quote || text[i] === '\n') return i + 1
    }
    return text.length
  }

  // From an opening bracket to after the one that closes it. In markup an apostrophe is just text, so only in code do
  // strings and comments count.
  function skipBlock(index: number, code: boolean) {
    const open = text[index]
    const close = { '(': ')', '{': '}', '[': ']' }[open]
    let depth = 0
    for (let i = index; i < text.length; i++) {
      if (code && (text[i] === '"' || text[i] === "'")) i = skipString(i) - 1
      else if (code && text.startsWith('//', i)) i = after('\n', i) - 1
      else if (code && text.startsWith('/*', i)) i = after('*/', i) - 1
      else if (text[i] === open) depth++
      else if (text[i] === close && --depth === 0) return i + 1
    }
    return text.length
  }

  // What a name with members is in the code, as far as a @foreach knows: item.Pad. undefined when it does not.
  function valueOf(term: string): CodeValue | undefined {
    const chain = /^([a-z_]\w*)((?:[?!]?\.[a-z_]\w*)*)$/i.exec(term.trim())
    if (!chain || !locals.has(chain[1])) return undefined
    let value: CodeValue | undefined = locals.get(chain[1])
    for (const member of chain[2].match(/\w+/g) ?? []) {
      if (value === null || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, member)) return undefined
      value = value[member]
    }
    return value
  }

  function textOf(term: string) {
    const value = valueOf(term)
    return typeof value === 'string' ? value : value === null ? '' : undefined
  }

  // One side of a comparison: a value from the code or one that is written there.
  function operand(term: string): CodeValue | undefined {
    const trimmed = term.trim()
    if (trimmed === 'null') return null
    if (/^(?:-?\d+(?:\.\d+)?|true|false)$/.test(trimmed)) return trimmed
    if (/^"(?:[^"\\]|\\.)*"$/.test(trimmed)) return trimmed.slice(1, -1).replace(/\\(.)/g, '$1')
    const known = valueOf(trimmed)
    // A value of an enum is its name, also in a list.
    return known === undefined && /^[A-Z]\w*\.\w+$/.test(trimmed) ? trimmed.split('.')[1] : known
  }

  // Whether a condition is true, when it is about an item of a @foreach. undefined when that cannot be told.
  function test(condition: string): boolean | undefined {
    const trimmed = condition.trim()
    for (const [operator, decides] of [['||', true], ['&&', false]] as const) {
      if (!trimmed.includes(operator)) continue
      const sides = trimmed.split(operator).map(test)
      return sides.includes(decides) ? decides : sides.includes(undefined) ? undefined : !decides
    }

    const isNull = /^(.+?)\s+is\s+(not\s+)?null$/.exec(trimmed)
    if (isNull) {
      const value = valueOf(isNull[1])
      return value === undefined ? undefined : (value === null) !== !!isNull[2]
    }
    const compared = /^([^=!<>]+?)\s*([=!]=)\s*([^=]+)$/.exec(trimmed)
    if (compared) {
      const [left, right] = [operand(compared[1]), operand(compared[3])]
      if (left === undefined || right === undefined || [left, right].some((side) => side !== null && typeof side === 'object')) return undefined
      return (left === right) === (compared[2] === '==')
    }
    const isEmpty = /^(!?)\s*string\.IsNullOr(?:Empty|WhiteSpace)\(([^()]+)\)$/i.exec(trimmed)
    if (isEmpty) {
      const value = textOf(isEmpty[2])
      return value === undefined ? undefined : !value.trim() !== !!isEmpty[1]
    }
    const flag = /^(!?)\s*([\w?.]+)$/.exec(trimmed)
    const value = flag ? valueOf(flag[2]) : undefined
    return value === 'true' || value === 'false' ? (value === 'true') !== !!flag![1] : undefined
  }

  // An expression after the @ at index, with the name to show for it. value: what it is, when that is known.
  function expression(index: number): { name: string; isName: boolean; end: number; value?: string } | null {
    if (text[index + 1] === '(') {
      const end = skipBlock(index + 1, true)
      // Of @(order?.Name ?? "-") the name says more than what is there without an order.
      const chain = /^\s*(?:await\s+)?([a-z_]\w*(?:[?!]?\.[a-z_]\w*)*)\s*(?:\?\?[^?][\s\S]*)?$/i.exec(text.slice(index + 2, end - 1))
      return { name: chain ? chain[1].match(/\w+/g)!.pop()! : '...', isName: false, end, value: chain ? textOf(chain[1]) : undefined }
    }
    const first = at(/@(?:await\s+)?([a-z_]\w*)/iy, index)
    if (!first) return null
    let name = first[1]
    let i = index + first[0].length
    for (;;) {
      const member = at(/[?!]?\.([a-z_]\w*)/iy, i)
      if (member) {
        i += member[0].length
        // The date says more than the ToString behind it.
        if (text[i] !== '(' || !/^To[A-Z]/.test(member[1])) name = member[1]
      } else if (text[i] === '(' || text[i] === '[') i = skipBlock(i, true)
      else return { name, isName: name === first[1], end: i, value: textOf(text.slice(index + 1, i)) }
    }
  }

  function attributeValue(index: number) {
    const quote = text[index] === '"' || text[index] === "'" ? text[index] : null
    let value = ''
    let names = ''
    let dynamic = false
    let i = quote ? index + 1 : index
    while (i < text.length && (quote ? text[i] !== quote : !/[\s>]/.test(text[i]))) {
      const found = text[i] === '@' && text[i + 1] !== '@' && !isWord(i - 1) ? expression(i) : null
      const known = found?.value ?? (found?.isName ? (options.parameter?.(found.name) ?? null) : null)
      if (found && known !== null) {
        value += known
        names += known
        i = found.end
      } else if (found) {
        dynamic = true
        names += found.name
        i = found.end
      } else {
        if (text.startsWith('@@', i)) i++
        value += text[i]
        names += text[i]
        i++
      }
    }
    return { value, names, dynamic, end: quote ? i + 1 : i }
  }

  // The value of an attribute like @onclick is code, which can have quotes of its own inside brackets.
  function skipCodeValue(index: number) {
    const quote = text[index]
    if (quote !== '"' && quote !== "'") return attributeValue(index).end
    for (let i = index + 1; i < text.length; i++) {
      if (text[i] === quote) return i + 1
      if (text[i] === '(' || text[i] === '{') i = skipBlock(i, true) - 1
    }
    return text.length
  }

  function tag(index: number) {
    const name = at(/<([a-z][\w.:-]*)/iy, index)![1]
    const isComponent = componentsAsTemplates && /^[A-Z]/.test(name)
    const htmlName = isComponent ? (name === 'NavLink' ? 'a' : 'template') : name
    let html = `<${htmlName} ${startAttribute}="${prefix}${index}"${isComponent ? ` ${componentAttribute}="${name}"` : ''}`
    let i = index + 1 + name.length
    while (i < text.length) {
      if (/\s/.test(text[i])) i++
      else if (text[i] === '>') {
        // One that is never closed, as it still is being typed, would take in the rest of the page.
        const isUnclosed = isComponent && !text.includes(`</${name}`, i)
        return { name, html: html + (isUnclosed ? `></${htmlName}>` : '>'), end: i + 1, isOpen: !isVoid(name) && !isUnclosed }
      } else if (text.startsWith('/>', i)) return { name, html: html + (isComponent ? `></${htmlName}>` : ' />'), end: i + 2, isOpen: false }
      // A new tag before this one is finished, as it still is being typed.
      else if (text[i] === '<') return { name, html: html + (isComponent ? `></${htmlName}>` : '>'), end: i, isOpen: !isVoid(name) && !isComponent }
      else if (text.startsWith('@*', i)) i = after('*@', i)
      else if (text.startsWith('@(', i)) i = skipBlock(i + 1, true)
      else {
        const attribute = at(/[^\s=<>/"']+/y, i)?.[0]
        if (!attribute) {
          i++
          continue
        }
        i += attribute.length
        const equals = at(/\s*=\s*/y, i)
        if (attribute.startsWith('@')) {
          if (equals) i = skipCodeValue(i + equals[0].length)
        } else if (!equals) html += ` ${attribute}`
        else {
          const { value, names, dynamic, end } = attributeValue(i + equals[0].length)
          i = end
          if (booleans.includes(attribute.toLowerCase()) && (dynamic || value.toLowerCase() === 'false')) continue
          const isName = ['class', 'style', 'id', 'src'].includes(attribute.toLowerCase())
          html += ` ${attribute}="${escape(isName ? value : names)}"`
        }
      }
    }
    return { name, html: html + (isComponent ? `></${htmlName}>` : '>'), end: text.length, isOpen: false }
  }

  // Comments, scripts and styles.
  function skipHidden(index: number) {
    if (text.startsWith('@*', index)) return after('*@', index)
    if (text.startsWith('<!--', index)) return after('-->', index)
    const hidden = at(/<(script|style)\b/iy, index)?.[1]
    return hidden ? after(`</${hidden}>`, index) : null
  }

  function elementEnd(index: number, end: number) {
    const open: string[] = []
    let i = index
    while (i < end) {
      const hidden = skipHidden(i)
      const closing = text[i] === '<' ? at(/<\/([a-z][\w.:-]*)\s*>/iy, i) : null
      if (hidden !== null) i = hidden
      else if (closing) {
        i += closing[0].length
        const match = open.lastIndexOf(closing[1])
        if (match >= 0) open.length = match
        if (open.length === 0) return i
      } else if (isTagStart(i) && (i === index || !isWord(i - 1))) {
        const found = tag(i)
        i = found.end
        if (found.isOpen) open.push(found.name)
        if (open.length === 0) return i
      } else i++
    }
    return end
  }

  // The one case of a switch that is shown. open is its {, value what it is on when that is known.
  function switchCase(open: number, close: number, value: string | null) {
    const chain = chains++
    const cases: { labels: string[]; start: number }[] = []
    for (let i = open + 1; i < close; ) {
      const hidden = skipHidden(i)
      const label = isWord(i - 1) ? null : at(/(?:case\s+((?:"[^"]*"|[^:"])*?)|default)\s*:/y, i)
      if (hidden !== null) i = hidden
      else if (label) {
        const previous = cases.at(-1)
        // case "a": case "b": are one.
        if (previous && !text.slice(previous.start, i).trim()) previous.labels.push(label[1] ?? '')
        else cases.push({ labels: [label[1] ?? ''], start: i + label[0].length })
        if (previous === cases.at(-1)) previous!.start = i + label[0].length
        i += label[0].length
      } else if (text[i] === '"') i = skipString(i)
      else if (text[i] === '{') i = skipBlock(i, false)
      else if (isTagStart(i) && !isWord(i - 1)) i = elementEnd(i, close)
      else i++
    }

    const html = cases.map(({ start }, index) => {
      const end = index + 1 < cases.length ? cases[index + 1].start : close
      if (start <= cursor && cursor < end) branches.set(chain, index)
      return code(start, end)
    })
    const known = value === null ? -1 : cases.findIndex(({ labels }) => labels.some((label) => label.replace(/^"|"$/g, '').split('.').pop() === value.split('.').pop()))
    const other = value === null ? 0 : cases.findIndex(({ labels }) => labels.includes(''))
    return html[known >= 0 ? known : (branches.get(chain) ?? other)] ?? ''
  }

  // An if, foreach, ... with what belongs to it, like its else. Of those that exclude each other one is shown.
  function flow(index: number) {
    const parts: string[] = []
    // Whether the condition of each part is true, as far as that is known.
    const holds: (boolean | undefined)[] = []
    const isChain = at(/if\b/y, index) !== null
    const chain = isChain ? chains++ : -1
    const finish = (end: number) => {
      if (parts.length === 0) return { html: '', end }
      // What is in a catch or finally is not what it normally looks like.
      if (!isChain) return { html: parts[0], end }
      const first = holds.findIndex((known) => known !== false)
      if (first < 0) return { html: '', end }
      if (holds[first]) return { html: parts[first], end }
      return { html: parts[branches.get(chain) ?? parts.length - 1] ?? parts.at(-1)!, end }
    }

    let i = index
    for (;;) {
      const start = i
      const word = at(flowWord, i)
      if (!word) return finish(i)
      i += word[0].length
      i += at(/\s*/y, i)![0].length
      const condition = i
      if (text[i] === '(') i = skipBlock(i, true)
      const on = text.slice(condition + 1, i - 1).trim()
      i += at(/\s*/y, i)![0].length
      if (text[i] !== '{') return finish(i)
      const end = skipBlock(i, false)
      if (word[0] === 'switch') return { html: switchCase(i, end - 1, textOf(on) ?? options.parameter?.(on) ?? null), end }
      const loop = word[0].endsWith('foreach') ? /^[\w.<>?,\[\]\s]*?\s(\w+)\s+in\s+(?:this\.)?([\w?.]+)$/.exec(on) : null
      const listed = loop && (valueOf(loop[2]) ?? options.list?.(loop[2]))
      if (loop && Array.isArray(listed)) return { html: each(loop[1], listed, i + 1, end - 1), end }
      parts.push(code(i + 1, end - 1))
      holds.push(word[0] === 'else' ? true : isChain ? test(on) : undefined)
      // The @ is in front of the first one.
      if (isChain && (parts.length === 1 ? start - 1 : start) <= cursor && cursor <= end) branches.set(chain, parts.length - 1)
      i = end
      const more = at(/\s*(?=(?:else|catch|finally)\b)/y, i)
      if (!more) return finish(i)
      i += more[0].length
    }
  }

  // What is in a @foreach, for each of its items. An @if in it has the same number every time.
  function each(variable: string, items: CodeValue[], index: number, end: number) {
    const [first, outer, hadOuter] = [chains, locals.get(variable), locals.has(variable)]
    let html = ''
    for (const item of items.slice(0, maxItems)) {
      chains = first
      locals.set(variable, item)
      html += code(index, end)
    }
    if (hadOuter) locals.set(variable, outer!)
    else locals.delete(variable)
    // Without items the ones after it keep their number.
    if (items.length === 0) code(index, end)
    return html
  }

  // In a block of C#, only the markup in it counts.
  function code(index: number, end: number) {
    let html = ''
    let i = index
    while (i < end) {
      const hidden = skipHidden(i)
      if (hidden !== null) i = hidden
      else if (text.startsWith('//', i)) i = after('\n', i)
      else if (text.startsWith('/*', i)) i = after('*/', i)
      else if (text[i] === '"') i = skipString(i)
      else if (text.startsWith('@:', i)) {
        const lineEnd = Math.min(end, after('\n', i))
        html += markup(i + 2, lineEnd)
        i = lineEnd
      } else if (isTagStart(i) && !isWord(i - 1)) {
        const close = elementEnd(i, end)
        html += markup(i, close)
        i = close
      } else if (!isWord(i - 1) && text[i - 1] !== '.' && at(flowStart, text[i] === '@' ? i + 1 : i)) {
        const found = flow(text[i] === '@' ? i + 1 : i)
        html += found.html
        i = found.end
      } else if (text[i] === '@' && !isWord(i - 1) && expression(i)) {
        const end = expression(i)!.end
        html += markup(i, end)
        i = end
      } else i++
    }
    return html
  }

  function markup(index: number, end: number): string {
    let html = ''
    let i = index
    while (i < end) {
      const hidden = skipHidden(i)
      if (hidden !== null) i = hidden
      else if (isTagStart(i)) {
        const found = tag(i)
        html += found.html
        i = found.end
      } else if (componentsAsTemplates && at(/<\/[A-Z]/y, i)) {
        const name = at(/<\/([\w.]+)/y, i)![1]
        html += name === 'NavLink' ? '</a>' : '</template>'
        i = after('>', i)
      } else if (text[i] !== '@' || isWord(i - 1)) html += text[i++]
      else if (text[i + 1] === '@') {
        html += '@'
        i += 2
      } else {
        const block = at(/@(code|functions|section\s+\w+)?\s*\{/y, i)
        if (block) {
          const open = i + block[0].length - 1
          const isCode = block[1] === 'code' || block[1] === 'functions'
          const close = skipBlock(open, isCode)
          if (!isCode) html += block[1] ? markup(open + 1, close - 1) : code(open + 1, close - 1)
          i = close
        } else if (at(flowStart, i + 1)) {
          const found = flow(i + 1)
          html += found.html
          i = found.end
        } else if (startsLine(i) && at(directive, i + 1)) i += 1 + at(directive, i + 1)![0].length
        else {
          const found = expression(i)
          // HTML from code, as far as it is known.
          const raw = at(/@\((?:\(MarkupString\)\s*(\w+)|new MarkupString\((\w+)\))\)/y, i)
          if (raw) html += options.parameter?.(raw[1] ?? raw[2]) ?? ''
          else if (found?.isName && options.isSlot?.(found.name)) html += `<template ${slotAttribute}="${found.name}"></template>`
          else if (found?.value !== undefined) html += escape(found.value)
          else html += found ? escape((found.isName && options.parameter?.(found.name)) || found.name) : '@'
          i = found ? found.end : i + 1
        }
      }
    }
    return html
  }

  return markup(0, text.length)
}
