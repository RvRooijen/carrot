import { groupHeader, type Styles } from './styles'
import { exampleElement, fillWith, htmlName, isPlainName, parseMarkup } from './markup'

// Draws an element with its CSS classes, as an image: an SVG with the HTML and the CSS that applies to it inside.
// An image cannot run scripts or load anything, and its CSS stays out of the app.

export interface PreviewTarget {
  // The file up to and including the tag, with the class attribute left out and marked with previewAttribute.
  markup: string
  tag: string
  // What is in the element, when that is only text.
  text: string | null
  // Markup that starts with an element like this one, to take the content from.
  example?: string
}

export interface ClassAttribute extends PreviewTarget {
  // The class the cursor is in.
  start: number
  end: number
  otherClasses: string[]
}

const previewAttribute = 'data-ide-preview'
const width = 300
const maxHeight = 160
// An element with content is laid out wider than the image and scaled down, to have room for it.
const contentScale = 2
const padding = 12

// null when the offset is not in the value of a class attribute.
export function classAttributeAt(text: string, offset: number): ClassAttribute | null {
  const before = text.slice(0, offset)
  const value = /\sclass\s*=\s*(["'])([^"'<>]*)$/i.exec(before.slice(-2000))
  if (!value) return null

  const attributeStart = offset - value[0].length
  const tagStart = [...before.slice(0, attributeStart + 1).matchAll(/<([a-z][\w.-]*)(?=\s)/gi)].pop()
  if (!tagStart) return null

  const typed = /\S*$/.exec(value[2])![0]
  const after = /^[^"'<>\r\n]*/.exec(text.slice(offset))![0]
  const rest = /^\S*/.exec(after)![0]
  const otherClasses = `${value[2].slice(0, value[2].length - typed.length)} ${after.slice(rest.length)}`
    .split(/\s+/)
    .filter((name) => name && !name.startsWith('@'))

  const tag = tagStart[1]
  const afterValue = text.slice(offset + after.length)
  const otherAttributes = /^["']([^<>]*?)\/?>/.exec(afterValue)?.[1] ?? ''
  const content = /^["'][^<>]*>([^<]*)<\/([\w.-]+)/.exec(afterValue)

  return {
    start: offset - typed.length,
    end: offset + rest.length,
    otherClasses,
    markup: `${text.slice(0, attributeStart)} ${previewAttribute} ${otherAttributes}>`,
    tag,
    text: content && content[2] === tag ? content[1].trim() : null
  }
}

// For an element that is not there yet: it goes where the offset is.
export function elementAt(text: string, offset: number, tag: string, example?: string): PreviewTarget {
  return { markup: `${text.slice(0, offset)}<${tag} ${previewAttribute}>`, tag, text: null, example }
}

// Monaco cuts markdown off at 100,000 characters, which would leave half an image.
const maxImageLength = 90_000

// What the details of a completion item show: the image, with the CSS below it.
export async function previewMarkdown(styles: Styles, target: PreviewTarget, classes: string[], css: string) {
  const image = await renderPreview(styles, target, classes)
  const parts: string[] = []
  if (image && image.src.length < maxImageLength) parts.push(`![](${image.src}|width=${image.width},height=${image.height})`)
  if (css) parts.push(`\`\`\`css\n${css}\n\`\`\``)
  return parts.length ? { value: parts.join('\n\n') } : undefined
}

// null when there is nothing to see, like for a class that hides the element.
async function renderPreview(styles: Styles, target: PreviewTarget, classes: string[]) {
  const page = await measuringPage()
  const { root, body, element } = build(page, target, classes)

  const scale = target.example && element.childElementCount ? contentScale : 1
  const layoutWidth = width * scale
  const frame = page.defaultView!.frameElement as HTMLElement
  frame.style.width = `${layoutWidth}px`
  frame.style.height = `${maxHeight * scale}px`

  const css = cssFor(styles, page)
  page.head.querySelector('style')!.textContent = css

  const view = page.defaultView!
  const box = element.getBoundingClientRect()
  if (box.width === 0 || box.height === 0) return null

  body.style.setProperty('background', surfaceBehind(element, view), 'important')
  const layoutHeight = Math.min(maxHeight * scale, Math.max(body.getBoundingClientRect().height, box.bottom + padding))
  const height = Math.ceil(layoutHeight / scale)

  const rootAttributes = root.map(([name, value]) => ` ${name}="${escapeXml(value)}"`).join('')
  const rootStyle = `width:${width}px!important;height:${height}px!important;margin:0!important;padding:0!important;background:#fff`
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${layoutWidth} ${height * scale}" style="${rootStyle}"${rootAttributes}>` +
    `<style>${escapeXml(css)}</style>` +
    `<foreignObject width="${layoutWidth}" height="${height * scale}">${new XMLSerializer().serializeToString(body)}</foreignObject></svg>`
  return { src: `data:image/svg+xml;base64,${toBase64(svg)}`, width, height }
}

// A hidden page to lay the element out in, to know its size and what is behind it.
let page: Promise<Document> | null = null

function measuringPage() {
  page ??= new Promise((resolve) => {
    const frame = document.createElement('iframe')
    frame.setAttribute('sandbox', 'allow-same-origin')
    frame.style.cssText = `position:fixed;left:-10000px;top:0;border:0;visibility:hidden`
    frame.srcdoc = '<!doctype html><html><head><style></style></head><body></body></html>'
    frame.onload = () => resolve(frame.contentDocument!)
    document.body.append(frame)
  })
  return page
}

// Puts the element in the page, inside the elements around it in the file. Those are there for their selectors
// and what they pass on; display: contents leaves out their own boxes.
function build(page: Document, target: PreviewTarget, classes: string[]) {
  const source = parseMarkup(target.markup)
  const original = source.querySelector(`[${previewAttribute}]`)

  // The svg that takes its place has a style of its own.
  const root = copiedAttributes(source.documentElement).filter(([name]) => name !== 'style')
  for (const { name } of [...page.documentElement.attributes]) page.documentElement.removeAttribute(name)
  for (const [name, value] of root) page.documentElement.setAttribute(name, value)

  const body = page.createElement('body')
  for (const [name, value] of copiedAttributes(source.body)) body.setAttribute(name, value)
  const bodyStyle = { display: 'block', position: 'static', margin: '0', padding: `${padding}px`, width: 'auto', height: 'auto', 'min-width': '0', 'min-height': '0', 'box-sizing': 'border-box', overflow: 'hidden' }
  for (const [name, value] of Object.entries(bodyStyle)) body.style.setProperty(name, value, 'important')
  page.body.replaceWith(body)

  const around: Element[] = []
  for (let parent = original?.parentElement; parent && parent !== source.body && parent !== source.documentElement; parent = parent.parentElement) around.unshift(parent)

  let container: HTMLElement = body
  for (const parent of around) {
    if (!isPlainName(parent.localName)) continue
    const copy = page.createElement(parent.localName)
    for (const [name, value] of copiedAttributes(parent)) copy.setAttribute(name, value)
    copy.style.setProperty('display', 'contents', 'important')
    container.append(copy)
    container = copy
  }

  const name = htmlName(target.tag)
  const element = page.createElement(isPlainName(name) ? name : 'div')
  if (original) for (const [name, value] of copiedAttributes(original)) element.setAttribute(name, value)
  if (classes.length) element.className = classes.join(' ')
  fillWith(element, target.text, target.example ? exampleElement(target.example) : null, copiedAttributes)
  container.append(element)

  return { root, body, element }
}

// What selectors look at and what changes how it looks; not event handlers, sources or Razor attributes.
const copied = /^(id|class|style|type|role|dir|lang|disabled|checked|value|placeholder|rows|cols|colspan|rowspan|open|data-[\w-]+|aria-[\w-]+)$/

export function copiedAttributes(element: Element) {
  return [...element.attributes]
    .filter(({ name, value }) => copied.test(name) && !name.startsWith('data-ide-') && (name !== 'style' || !value.includes('@')))
    .map(({ name, value }) => [name, name === 'style' ? withoutLoading(value) : value] as const)
}

// Nothing is loaded for a preview; images that are in the CSS itself do show.
function withoutLoading(css: string) {
  return css.replace(/url\((?!["']?data:)(?:"[^"]*"|'[^']*'|[^)]*)\)/g, "url('data:,')")
}

// Only the rules for what is in the page, as a whole framework is too much for one image.
function cssFor(styles: Styles, page: Document) {
  const view = page.defaultView!

  const matches = (selector: string, root: boolean) => {
    try {
      return root ? page.documentElement.matches(selector) : page.querySelector(selector) !== null
    } catch {
      return false
    }
  }

  const collect = (rules: CSSRuleList): string => {
    let css = ''
    for (const rule of rules) {
      if (rule instanceof CSSStyleRule) {
        // ::before is drawn with its element, which is what can be matched.
        const selector = rule.selectorText.replace(/(^|[\s>+~,(])?::[\w-]+(?:\([^)]*\))?/g, (_, lead?: string) => (lead === undefined ? '' : `${lead}*`))
        if (matches(selector, false)) css += rule.cssText + '\n'
        // In the image the root is the svg, not html.
        if (/\bhtml\b/.test(selector) && matches(selector, true)) css += `:root { ${rule.style.cssText} }\n`
      } else if (rule instanceof CSSMediaRule) {
        // Decided here, as the scaled image has another width than the page.
        if (view.matchMedia(rule.conditionText).matches) css += collect(rule.cssRules)
      } else if (rule instanceof CSSGroupingRule) {
        const inner = collect(rule.cssRules)
        if (inner) css += `${groupHeader(rule)} {\n${inner}}\n`
      } else if (rule instanceof CSSLayerStatementRule) {
        css += rule.cssText + '\n'
      }
    }
    return css
  }

  return withoutLoading(styles.sheets.map(({ sheet }) => collect(sheet.cssRules)).join(''))
}

// The color the element is on: light text on a dark navbar would not be visible on white.
function surfaceBehind(element: Element, view: Window) {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const color = view.getComputedStyle(parent).backgroundColor
    if (color !== 'rgba(0, 0, 0, 0)') return color
  }
  return '#fff'
}

function escapeXml(text: string) {
  return text
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function toBase64(text: string) {
  let binary = ''
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte)
  return btoa(binary)
}
