import { componentAttribute, isVoid, razorToHtml } from './razorHtml'

// Building a piece of a page from HTML and Razor. What Razor is made into is in razorHtml.ts.

// The browser's parser does not know <Component />, and would put everything after it inside. It also makes names
// lowercase, so a component's own name is kept in an attribute.
export function parseMarkup(markup: string) {
  const named = markup.replace(/(?<!\w)<([A-Z][\w.]*)(?=[\s/>])/g, `<$1 ${componentAttribute}="$1"`)
  const closed = named.replace(/<([a-z][\w.-]*)((?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?)\/>/gi, (whole, tag: string, attributes: string) =>
    isVoid(tag.toLowerCase()) ? whole : `<${tag}${attributes}></${tag}>`
  )
  return new DOMParser().parseFromString(closed, 'text/html')
}

// The name of the element a tag becomes on the page.
export function htmlName(tag: string) {
  const name = tag.toLowerCase()
  return name === 'navlink' ? 'a' : name
}

// Tags like <List<string>> in Razor code end up as elements with names that XML does not allow.
export function isPlainName(name: string) {
  return /^[a-z][\w-]*$/.test(name) && !['script', 'style', 'iframe', 'object', 'embed', 'link', 'meta'].includes(name)
}

// How much of a file is read for the content of one element.
const maxExample = 20_000

// The element the markup starts with.
export function exampleElement(markup: string) {
  const html = razorToHtml(markup.slice(0, maxExample))
  // In a template a tr or td can be on its own.
  const element = parseMarkup(`<template>${html}</template>`).querySelector('template')?.content.firstElementChild
  return element && new RegExp(`^<${element.localName}[\\s>/]`, 'i').test(markup) ? element : null
}

const samples: Record<string, string> = {
  ul: '<li>First</li><li>Second</li>',
  ol: '<li>First</li><li>Second</li>',
  dl: '<dt>Term</dt><dd>Description</dd>',
  select: '<option>Preview</option>',
  table: '<thead><tr><th>Name</th><th>Value</th></tr></thead><tbody><tr><td>First</td><td>1</td></tr><tr><td>Second</td><td>2</td></tr></tbody>'
}

// A gray block in the place of an image that is not loaded.
const imagePlaceholder = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="48" height="32"><rect width="48" height="32" fill="#999"/></svg>')}`

const maxElements = 80

type Attributes = (element: Element) => (readonly [string, string])[]

// Gives an element its content: the text, else what is in the example, else something that fits the tag.
export function fillWith(element: HTMLElement, text: string | null, example: Element | null, attributesOf: Attributes) {
  const name = element.localName
  addWhatItNeeds(element)
  if (name === 'input' && !element.hasAttribute('value') && !element.hasAttribute('placeholder')) element.setAttribute('value', text || 'Preview')
  if (isVoid(name)) return

  if (text) element.textContent = text
  else if (example) copyContent(example, element, attributesOf, { left: maxElements })
  if (!element.textContent?.trim() && !element.childElementCount) {
    if (samples[name]) element.innerHTML = samples[name]
    else element.textContent = 'Preview'
  }
}

// What a component is on the page once it is filled in (components.ts).
export const componentTag = 'ide-component'
export const filledAttribute = 'data-ide-filled'

// Components that put their content in the head of the page.
const inHead = ['pagetitle', 'headcontent']

function addWhatItNeeds(element: HTMLElement) {
  if (element.localName === 'img') element.setAttribute('src', imagePlaceholder)
  // Without it the browser does not see a link.
  if (element.localName === 'a') element.setAttribute('href', '#')
}

// What a component renders is not known here: it has no box of its own around its content, and without content it is
// a block with its name.
function showComponent(element: HTMLElement, name: string) {
  if (element.childElementCount || element.textContent?.trim()) {
    element.style.display = 'contents'
    return
  }
  element.textContent = name
  element.style.cssText = 'display:inline-block;padding:2px 8px;border:1px dashed #999;border-radius:4px;opacity:0.7'
}

const svgNamespace = 'http://www.w3.org/2000/svg'

// How an SVG looks is all in its attributes, so those go along. Nothing is run or loaded.
function copySvg(from: Element, page: Document, attributesOf: Attributes, budget: { left: number }) {
  const copy = page.createElementNS(svgNamespace, from.localName)
  for (const { name, value } of from.attributes) {
    const loads = /href$/.test(name) ? !value.startsWith('#') : name !== 'xmlns' && value.includes('//')
    if (/^[a-z][\w:-]*$/i.test(name) && !/^on|^data-ide-|^xmlns:/.test(name) && !loads) copy.setAttribute(name, value)
  }
  for (const [name, value] of attributesOf(from)) copy.setAttribute(name, value)
  copyContent(from, copy, attributesOf, budget)
  return copy
}

// budget: how many elements it may still become.
export function copyContent(from: Element, to: Element, attributesOf: Attributes, budget: { left: number }) {
  for (const node of from.childNodes) {
    if (node instanceof Text) {
      to.append(node.data)
    } else if (node instanceof Element && budget.left > 0) {
      const name = htmlName(node.localName)
      if (!isPlainName(name) || inHead.includes(node.getAttribute(componentAttribute)?.toLowerCase() ?? name)) continue
      budget.left--
      if (node.namespaceURI === svgNamespace) {
        to.append(copySvg(node, to.ownerDocument, attributesOf, budget))
        continue
      }
      const copy = to.ownerDocument.createElement(name)
      for (const [attribute, value] of attributesOf(node)) copy.setAttribute(attribute, value)
      addWhatItNeeds(copy)
      copyContent(node, copy, attributesOf, budget)
      // One that is filled in and still empty shows nothing for real.
      if (node.hasAttribute(filledAttribute)) copy.style.display = 'contents'
      else if (String(copy) === '[object HTMLUnknownElement]' || name === componentTag) showComponent(copy, node.getAttribute(componentAttribute) ?? name)
      to.append(copy)
    }
  }
}

// In @code { }, where < is an operator or a type argument.
export function inCodeBlock(before: string) {
  const start = [...before.matchAll(/@(?:code|functions)\s*\{/g)].pop()
  if (!start) return false
  let depth = 0
  for (const character of before.slice(start.index)) {
    if (character === '{') depth++
    else if (character === '}') depth--
  }
  return depth > 0
}

export interface MarkupElement {
  tag: string
  start: number
  // Where its start tag ends.
  openEnd: number
  end: number
  parent: MarkupElement | null
}

// The innermost element around an offset.
export function elementAround(text: string, offset: number) {
  // Comments, scripts and styles match whole, so that what is in them is skipped. A < right after a name is a type argument.
  const parts = /@\*[\s\S]*?\*@|<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1>|<\/([a-z][\w.-]*)\s*>|(?<!\w)<([a-z][\w.-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>/gi
  const open: MarkupElement[] = []
  let found: MarkupElement | null = null
  const close = (element: MarkupElement, end: number) => {
    element.end = end
    if (element.start <= offset && offset <= end && (!found || element.start > found.start)) found = element
  }

  for (const match of text.matchAll(parts)) {
    const [whole, , closing, opening, attributes] = match
    const end = match.index + whole.length
    if (closing) {
      const index = open.map((element) => element.tag).lastIndexOf(closing)
      if (index < 0) continue
      // What is still open inside it was never closed.
      for (const unclosed of open.splice(index + 1)) close(unclosed, match.index)
      close(open.pop()!, end)
    } else if (opening) {
      const element: MarkupElement = { tag: opening, start: match.index, openEnd: end, end, parent: open.at(-1) ?? null }
      if (attributes.trimEnd().endsWith('/') || isVoid(opening)) close(element, end)
      else open.push(element)
    }
  }
  for (const unclosed of open) close(unclosed, text.length)
  return found as MarkupElement | null
}
