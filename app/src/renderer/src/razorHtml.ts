// Makes plain HTML of Razor, to look at without running anything. Code is left out, what is in an @if or @foreach is
// there once, and an expression is its name: @order.Customer.Name becomes Name. Every tag gets where it starts in the
// text as data-ide-start, so an element on the page can be found back in the file.

export const startAttribute = 'data-ide-start'

const voidTags = ['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']

export function isVoid(tag: string) {
  return voidTags.includes(tag)
}

const directive = /(?:page|using|inject|inherits|layout|attribute|typeparam|implements|rendermode|namespace|model|addTagHelper|removeTagHelper|tagHelperPrefix|preservewhitespace)\b(?![.(\[?])[^\r\n]*/y
const flowStart = /(?:(?:if|foreach|for|while|switch|using|lock)\s*\(|await\s+(?:foreach|using)\s*\(|(?:try|do)\s*\{)/y
const flowWord = /(?:else\s+if|if|await\s+foreach|await\s+using|foreach|for|while|switch|using|lock|else|try|catch|finally|do)\b/y
const booleans = ['disabled', 'checked', 'readonly', 'required', 'selected', 'open', 'hidden', 'multiple']

export function razorToHtml(text: string) {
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

  // An expression after the @ at index, with the name to show for it.
  function expression(index: number) {
    if (text[index + 1] === '(') return { name: '...', end: skipBlock(index + 1, true) }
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
      else return { name, end: i }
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
      if (found) {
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
    let html = `<${name} ${startAttribute}="${index}"`
    let i = index + 1 + name.length
    while (i < text.length) {
      if (/\s/.test(text[i])) i++
      else if (text[i] === '>') return { name, html: html + '>', end: i + 1, isOpen: !isVoid(name.toLowerCase()) }
      else if (text.startsWith('/>', i)) return { name, html: html + ' />', end: i + 2, isOpen: false }
      // A new tag before this one is finished, as it still is being typed.
      else if (text[i] === '<') return { name, html: html + '>', end: i, isOpen: !isVoid(name.toLowerCase()) }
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
          if (dynamic && booleans.includes(attribute.toLowerCase())) continue
          const isName = ['class', 'style', 'id', 'src'].includes(attribute.toLowerCase())
          html += ` ${attribute}="${escape(isName ? value : names)}"`
        }
      }
    }
    return { name, html: html + '>', end: text.length, isOpen: false }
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

  // An if, foreach, ... with what belongs to it, like its else.
  function flow(index: number) {
    let html = ''
    let i = index
    for (;;) {
      const word = at(flowWord, i)
      if (!word) return { html, end: i }
      i += word[0].length
      i += at(/\s*/y, i)![0].length
      if (text[i] === '(') i = skipBlock(i, true)
      i += at(/\s*/y, i)![0].length
      if (text[i] !== '{') return { html, end: i }
      const end = skipBlock(i, false)
      html += code(i + 1, end - 1)
      i = end
      const more = at(/\s*(?=(?:else|catch|finally)\b)/y, i)
      if (!more) return { html, end: i }
      i += more[0].length
    }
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
          html += found ? found.name : '@'
          i = found ? found.end : i + 1
        }
      }
    }
    return html
  }

  return markup(0, text.length)
}
