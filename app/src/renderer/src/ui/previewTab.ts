import { codeLists } from '../codeLists'
import { fillComponents, isLayout, isRoutedPage, pageInLayout, type RazorPage } from '../components'
import { copiedAttributes } from '../cssPreview'
import { flushSync, openDocument, openPage } from '../documents'
import { editor, monaco, onEditor, pathOf } from '../editor'
import { componentTag, copyContent, elementAround, inCodeBlock } from '../markup'
import { componentAttribute, razorToHtml, slotAttribute, startAttribute } from '../razorHtml'
import { rpc } from '../rpc'
import { parseStyles, ruleHeaders, selectorAt, withoutStates, type Styles } from '../styles'
import { onWindow, windowOf } from '../windows'
import { closeContextMenu, showContextMenu, type MenuItem } from './contextMenu'
import { icons } from './icons'
import { askText } from './inputDialog'
import { setStatus } from './status'
import { activeTab, addPage, fileInEditor, isPageShown, openPaths, type Page } from './tabs'
import type { ElementUsage, RazorComponent, Stylesheet } from '../../../shared/protocol'

// A tab with the page of the Razor, HTML or CSS file you were in last, as it looks with the project's CSS. What the
// cursor is in is outlined, and a click on the page goes to the tag. Beside the code or in a window of its own it follows
// what is typed.

const previewId = 'ide:preview'
const pane = document.createElement('div')
pane.id = 'preview'
const bar = document.createElement('div')
bar.className = 'preview-bar'
const fileLabel = document.createElement('span')
fileLabel.className = 'file'
const viewPicker = document.createElement('select')
viewPicker.title = 'Size of the screen the page is shown on'
const zoomOut = barButton('\u2212', 'Zoom out (Ctrl+scroll)')
const zoomLevel = barButton('', 'Back to a size that fits')
const zoomIn = barButton('+', 'Zoom in (Ctrl+scroll)')
const stage = document.createElement('div')
stage.className = 'preview-stage'
const message = document.createElement('div')
message.className = 'message'
message.hidden = true

// No scripts: the page is only looked at. The app itself listens to clicks in it.
const frame = document.createElement('iframe')
frame.setAttribute('sandbox', 'allow-same-origin')
frame.srcdoc = '<!doctype html><html><head></head><body></body></html>'
// The document in the frame. Moved to another group or window the frame can load again, with a new one.
let loaded: Document | null = null
frame.onload = () => {
  loaded = frame.contentDocument!
  shown = null
  overlays = []
  listen(loaded)
  schedule(0)
}

// A whole page is laid out at least this wide and scaled to fit, so it is the desktop version of it.
const desktopWidth = 1280
const maxElements = 5000

// Aspect ratios with the size such a screen usually has, as the CSS goes by the width.
const views = [
  { label: 'Fit the content', value: '' },
  { label: '16:9 desktop', value: '1920x1080' },
  { label: '16:10 laptop', value: '1440x900' },
  { label: '4:3 tablet', value: '1024x768' },
  { label: '3:4 tablet, upright', value: '768x1024' },
  { label: '9:19.5 phone', value: '390x844' }
]
const customView = 'custom'
let view = localStorage.getItem('preview:view') ?? ''

// null: whatever fits. Zooming only makes it bigger or smaller; the page keeps the width it is laid out at.
let zoom: number | null = null
let scale = 1
const zoomSteps = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4]

// The tab comes with the first file it can show, until it is closed. Alt+P brings it back.
let enabled = localStorage.getItem('preview') !== 'off'
const tab: Page = {
  title: 'Preview',
  icon: icons.preview,
  element: pane,
  onShow: () => {
    followSize()
    refresh()
  },
  onClose: () => setEnabled(false)
}
let timer: number | undefined
let request = 0

// The markup file on the page. It stays there while its stylesheet is in front.
let shown: {
  path: string
  text: string
  html: string
  // What the component you are in is made into, when that is not the page itself.
  ownHtml: string
  components: Map<string, RazorComponent>
  page: RazorPage
  sheets: Stylesheet[]
  styles: Styles
} | null = null
let lastMarkup: string | null = null
// The page a component was opened from with a click: that stays the page while you are in the component.
let openedFrom: string | null = null
// The last file with a @page you were in, for the @Body of its layout.
let lastPage: string | null = null

// Per file, the branch of each @if with an else that the cursor was in last.
const branches = new Map<string, Map<number, number>>()

const previewLanguages = ['razor', 'html', 'css']

// In the corner of a file the preview can show.
function addOpenButton(target: monaco.editor.IStandaloneCodeEditor) {
  const button = document.createElement('button')
  button.className = 'icon-button open-preview'
  button.title = 'Show in the preview'
  button.innerHTML = icons.preview
  button.hidden = true
  button.onmousedown = (event) => event.preventDefault()
  button.onclick = openPreview
  target.addOverlayWidget({
    getId: () => 'ide.openPreview',
    getDomNode: () => button,
    getPosition: () => ({ preference: monaco.editor.OverlayWidgetPositionPreference.TOP_RIGHT_CORNER })
  })
  target.onDidChangeModel(() => (button.hidden = !previewLanguages.includes(target.getModel()?.getLanguageId() ?? '')))
}

// The observer of the window the preview is in, as one of another window sleeps while that is not visible.
let sizeObserver: { window: Window; stop: () => void } | null = null

function followSize() {
  const target = windowOf(stage) as Window & typeof globalThis
  if (sizeObserver?.window === target) return
  sizeObserver?.stop()
  const observer = new target.ResizeObserver(fit)
  observer.observe(stage)
  sizeObserver = { window: target, stop: () => observer.disconnect() }
}

export function initPreview() {
  bar.append(fileLabel, zoomOut, zoomLevel, zoomIn, viewPicker)
  stage.append(frame, message)
  pane.append(bar, stage)
  fillViewPicker()
  viewPicker.onchange = chooseView
  zoomOut.onclick = () => setZoom(zoomSteps.filter((step) => step < scale - 0.005).at(-1) ?? zoomSteps[0])
  zoomIn.onclick = () => setZoom(zoomSteps.find((step) => step > scale + 0.005) ?? zoomSteps.at(-1)!)
  zoomLevel.onclick = () => setZoom(null)
  dragToScroll(stage)
  stage.addEventListener('wheel', (event) => zoomWithWheel(event, event.clientX, event.clientY), { passive: false })

  onEditor((source) => {
    addOpenButton(source)
    source.onDidChangeModel(() => {
      if (enabled && previewLanguages.includes(source.getModel()?.getLanguageId() ?? '')) addPage(previewId, tab)
      if (source === editor) activeFileChanged()
    })
    source.onDidChangeCursorPosition(() => source === editor && schedule(60))
    source.onDidChangeModelContent(() => source === editor && schedule(120))
  })
  // Files can have changed in another program.
  onWindow((target) => target.addEventListener('focus', refresh))
}

// Also by going to another group.
export function activeFileChanged() {
  if (openPaths().length === 0) lastMarkup = openedFrom = lastPage = null
  const model = editor.getModel()
  if (model?.getLanguageId() === 'razor' && isRoutedPage(model.getValue())) lastPage = pathOf(model.uri) ?? lastPage
  refresh()
}

function refresh() {
  forgetFiles()
  schedule(0)
}

// For tabs that come back after a restart.
export function previewPage(id: string) {
  return id === previewId && enabled ? tab : null
}

export function isPreview(id: string) {
  return id === previewId
}

export async function openPreview() {
  setEnabled(true)
  addPage(previewId, tab)
  await openPage(previewId)
}

// To the preview, and from there back to the file.
export function togglePreview() {
  const file = fileInEditor()
  if (activeTab() !== previewId) openPreview()
  else if (file) openDocument(file)
}

function setEnabled(value: boolean) {
  enabled = value
  localStorage.setItem('preview', value ? 'on' : 'off')
}

function schedule(delay: number) {
  window.clearTimeout(timer)
  timer = window.setTimeout(update, delay)
}

async function update() {
  // While the frame loads there is nothing to draw on; it asks again when it is done.
  if (!isPageShown(previewId) || !loaded || frame.contentDocument !== loaded) return
  const current = ++request
  const model = editor.getModel()
  const path = (model && pathOf(model.uri)) ?? ''
  const isCss = model?.getLanguageId() === 'css'
  const position = editor.getPosition()
  const offset = model && position ? model.getOffsetAt(position) : 0
  const ownText = model?.getValue() ?? ''
  const selector = isCss ? selectorAt(ownText, offset) : null

  const markupPath = isCss ? await markupFor(path, selector) : pageFor(path, model?.getLanguageId())
  if (current !== request) return
  message.hidden = markupPath !== null
  message.textContent = isCss ? 'No Razor or HTML file uses this stylesheet yet.' : 'Open a Razor or HTML file to see it here.'
  fileLabel.textContent = markupPath && fileName(markupPath)
  fileLabel.title = markupPath ?? ''
  if (!markupPath) return

  const text = markupPath === path ? ownText : await textOf(markupPath)
  const isOwn = markupPath === path
  // In a component on the page, its own branches follow the cursor.
  const ownHtml = !isOwn && !isCss && /\.razor$/i.test(path) ? toHtml(path, ownText, '', offset) : ''
  const html = toHtml(markupPath, text, await codeBehind(markupPath), isCss ? hiddenClass(markupPath, text, selector) : isOwn ? offset : -1)
  const hasBody = html.includes(`${slotAttribute}=`)
  const components = hasBody || html.includes(`${componentAttribute}=`) ? withOwnText(await componentsFor(markupPath), path, ownText) : noComponents
  const isSame = shown?.path === markupPath && shown.html === html && shown.ownHtml === ownHtml && shown.components === components
  const body = hasBody ? pageInLayout(markupPath, components, lastPage) : null
  const filled = isSame ? shown!.page : fillComponents(markupPath, text, html, components, body, (file) => branches.get(file))

  let sheets = [...(await stylesheetsFor(markupPath)), ...filled.sheets]
  if (isCss) {
    const own = { path, text: ownText }
    sheets = sheets.some((s) => samePath(s.path, path)) ? sheets.map((s) => (samePath(s.path, path) ? own : s)) : [...sheets, own]
  }
  const styles = parseStyles(sheets, text)
  if (!isSame || shown!.styles !== styles) {
    const css = await Promise.all(styles.sheets.map(({ path: from, sheet }) => cssText(sheet, from.startsWith('<style>') ? markupPath : from)))
    const page = loaded
    if (!page) return
    const content = await buildBody(page, filled)
    if (current !== request || page !== loaded) return
    draw(page, css, content, shown?.path === markupPath)
    shown = { path: markupPath, text, html, ownHtml, components, page: filled, sheets, styles }
    findOverlays(page)
    fit()
  }
  lastMarkup = markupPath
  if (current !== request) return
  const number = filled.files.findIndex((file) => samePath(file.path, path))
  const elements = isCss ? elementsOf(selector) : number < 0 ? [] : elementsAt(ownText, offset, number)
  showOverlaysWith(elements)
  outline(elements.flatMap(withBox))
}

// For a file that is not a stylesheet. Code-behind goes with its markup, and other files leave the page as it is.
function pageFor(path: string, language?: string) {
  const markup = path.replace(/(\.(?:razor|cshtml))\.cs$/i, '$1')
  if (markup === path && language !== 'razor' && language !== 'html') return lastMarkup

  if (openedFrom && shown?.path === openedFrom && shown.page.files.some((file) => samePath(file.path, markup))) return openedFrom
  openedFrom = null
  return markup
}

// code: the .razor.cs of the file, for the lists in it.
function toHtml(path: string, text: string, code: string, cursor: number) {
  let chosen = branches.get(path)
  if (!chosen) branches.set(path, (chosen = new Map()))
  return razorToHtml(text, {
    cursor,
    branches: chosen,
    componentsAsTemplates: true,
    isSlot: (name) => name === 'Body' && isLayout(text),
    list: codeLists(`${text}\n${code}`)
  })
}

// Empty without one. As it is typed when it is open, and otherwise read once per time the page is drawn.
function codeBehind(path: string) {
  if (!/\.razor$/i.test(path)) return ''
  const open = monaco.editor.getModel(monaco.Uri.file(`${path}.cs`))
  if (open) return open.getValue()
  let text = codeBehinds.get(path)
  if (!text) codeBehinds.set(path, (text = rpc('getDocumentText', { path: `${path}.cs` }).catch(() => '')))
  return text
}

// For a selector that is about nothing on the page, where its class is in the file: in another branch of an @if. -1
// when the page can stay as it is.
function hiddenClass(path: string, text: string, selector: string | null) {
  const classes = [...(selector ?? '').matchAll(/\.([\w-]+)/g)].map((match) => match[1])
  const name = classes.at(-1)
  if (!name || (shown?.path === path && shown.text === text && elementsOf(selector).length)) return -1
  return [...text.matchAll(/\bclass\s*=\s*"([^"]*)"/gi)].find((match) => match[1].split(/\s+/).includes(name))?.index ?? -1
}

function samePath(a: string, b: string) {
  return a.toLowerCase() === b.toLowerCase()
}

// For a stylesheet: the page that was there when the rule the cursor is in is about something on it, the file the
// stylesheet belongs to, or else a file with the class.
async function markupFor(path: string, selector: string | null) {
  if (lastMarkup && shown?.path === lastMarkup && elementsOf(selector).length) return lastMarkup
  if (/\.(razor|cshtml)\.css$/i.test(path)) return path.slice(0, -'.css'.length)

  const classes = [...(selector ?? '').matchAll(/\.([\w-]+)/g)].map((match) => match[1])
  if (lastMarkup && classes.length === 0) return lastMarkup
  if (lastMarkup) {
    const words = new Set((await textOf(lastMarkup)).match(/[\w-]+/g))
    if (classes.some((name) => words.has(name))) return lastMarkup
  }
  usages ??= rpc('getMarkupElements', { path })
  const found = await usages
  return found.find((usage) => usage.classes.split(' ').some((name) => classes.includes(name)))?.path ?? lastMarkup ?? found[0]?.path ?? null
}

async function textOf(path: string) {
  return monaco.editor.getModel(monaco.Uri.file(path))?.getValue() ?? rpc('getDocumentText', { path }).catch(() => '')
}

// What is asked of the server once per time the page is drawn.
let usages: Promise<ElementUsage[]> | null = null
let stylesheets: { path: string; sheets: Promise<Stylesheet[]> } | null = null
let assets = new Map<string, Promise<string | null>>()
let codeBehinds = new Map<string, Promise<string>>()
let components: { path: string; byName: Promise<Map<string, RazorComponent>> } | null = null
const noComponents = new Map<string, RazorComponent>()
let cssTexts = new WeakMap<CSSStyleSheet, Promise<string>>()

function forgetFiles() {
  usages = null
  stylesheets = null
  components = null
  assets = new Map()
  codeBehinds = new Map()
  cssTexts = new WeakMap()
}

function stylesheetsFor(path: string) {
  if (stylesheets?.path !== path) stylesheets = { path, sheets: flushSync().then(() => rpc('getStylesheets', { path })) }
  return stylesheets.sheets
}

function componentsFor(path: string) {
  if (components?.path !== path) {
    const byName = flushSync()
      .then(() => rpc('getComponents', { path }))
      .then((found) => new Map(found.map((component) => [component.name, component])))
    components = { path, byName }
  }
  return components.byName
}

// A component that is being typed in, with its text as it is now.
let typed: { base: Map<string, RazorComponent>; text: string; result: Map<string, RazorComponent> } | null = null

function withOwnText(base: Map<string, RazorComponent>, path: string, text: string) {
  const component = [...base.values()].find((candidate) => samePath(candidate.path, path))
  if (!component || component.text === text) return base
  if (typed?.base !== base || typed.text !== text) typed = { base, text, result: new Map(base).set(component.name, { ...component, text }) }
  return typed.result
}

function asset(from: string, url: string) {
  const key = `${from}|${url}`
  let found = assets.get(key)
  if (!found) {
    found = rpc('getAsset', { from, url }).catch(() => null)
    assets.set(key, found)
  }
  return found
}

// The rules as the browser read them, with images and fonts of the project in it. Nothing comes from the internet.
function cssText(sheet: CSSStyleSheet, from: string) {
  let text = cssTexts.get(sheet)
  if (!text) {
    text = withAssets([...sheet.cssRules].map((rule) => rule.cssText).join('\n'), from)
    cssTexts.set(sheet, text)
  }
  return text
}

async function withAssets(css: string, from: string) {
  const pattern = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"']*?))\s*\)/g
  const urls = new Set([...css.matchAll(pattern)].map((match) => match[1] ?? match[2] ?? match[3]))
  const found = new Map<string, string>()
  for (const url of urls) {
    if (url.startsWith('data:') || url.startsWith('#')) found.set(url, url)
    else found.set(url, (await asset(from, url)) ?? 'data:,')
  }
  return css.replace(pattern, (_, double, single, bare) => `url("${found.get(double ?? single ?? bare)}")`)
}

const sourceAttribute = 'data-ide-src'

// See RazorPage.files.
function fileNumber(element: Element) {
  const [first, second] = (element.getAttribute(startAttribute) ?? '').split(':')
  return second === undefined ? 0 : Number(first)
}

function tagOf(element: Element, page: RazorPage) {
  return { ...page.files[fileNumber(element)], start: Number(element.getAttribute(startAttribute)!.split(':').pop()) }
}

async function buildBody(page: Document, { source, files }: RazorPage) {
  const attributesOf = (element: Element) => {
    const attributes = copiedAttributes(element)
    const start = element.getAttribute(startAttribute)
    if (start !== null) attributes.push([startAttribute, start])
    const src = element.getAttribute('src')
    if (src && element.localName === 'img') attributes.push([sourceAttribute, src])
    for (const name of ['width', 'height', 'hidden']) {
      const value = element.getAttribute(name)
      if (value !== null) attributes.push([name, value])
    }
    return attributes
  }

  const body = page.createElement('body')
  for (const [name, value] of copiedAttributes(source.body)) body.setAttribute(name, value)
  copyContent(source.body, body, attributesOf, { left: maxElements })
  await Promise.all(
    [...body.querySelectorAll(`img[${sourceAttribute}]`)].map(async (image) => {
      const { path } = files[fileNumber(image)]
      const data = await asset(path, image.getAttribute(sourceAttribute)!)
      if (data) image.setAttribute('src', data)
    })
  )
  return { body, root: copiedAttributes(source.documentElement) }
}

const outlineCss = `
[data-ide-overlay] { display: none !important; }
[data-ide-hover] { outline: 1px dashed #5c9fd6 !important; outline-offset: -1px !important; }
[data-ide-active] { outline: 2px solid #2f65ca !important; outline-offset: -2px !important; }
[${startAttribute}] { cursor: pointer !important; }
[data-ide-dragging], [data-ide-dragging] * { cursor: grabbing !important; }`

function draw(page: Document, css: string[], { body, root }: Awaited<ReturnType<typeof buildBody>>, keepScroll: boolean) {
  const view = page.defaultView!
  const { scrollX, scrollY } = view

  for (const { name } of [...page.documentElement.attributes]) page.documentElement.removeAttribute(name)
  for (const [name, value] of root) page.documentElement.setAttribute(name, value)

  // Only what changed is set, as the browser reads a whole framework again otherwise.
  const texts = [...css, outlineCss]
  const elements = [...page.head.querySelectorAll('style')]
  while (elements.length > texts.length) elements.pop()!.remove()
  texts.forEach((text, index) => {
    const element = elements[index] ?? page.head.appendChild(page.createElement('style'))
    if (element.textContent !== text) element.textContent = text
  })

  page.body.replaceWith(body)
  view.scrollTo(keepScroll ? scrollX : 0, keepScroll ? scrollY : 0)
}

function barButton(text: string, title: string) {
  const button = document.createElement('button')
  button.textContent = text
  button.title = title
  // The keyboard stays with the editor.
  button.onmousedown = (event) => event.preventDefault()
  return button
}

// x and y: the place in the window that stays where it is, the middle when not given.
function setZoom(value: number | null, x?: number, y?: number) {
  const box = stage.getBoundingClientRect()
  const [inStageX, inStageY] = [(x ?? box.left + box.width / 2) - box.left, (y ?? box.top + box.height / 2) - box.top]
  const before = frame.getBoundingClientRect()
  const [pageX, pageY] = [(box.left + inStageX - before.left) / scale, (box.top + inStageY - before.top) / scale]

  zoom = value && Math.min(Math.max(value, zoomSteps[0]), zoomSteps.at(-1)!)
  fit()
  if (!zoom) return

  stage.scrollLeft = frame.offsetLeft + pageX * scale - inStageX
  // Without a chosen screen the frame is as high as the pane and the page scrolls inside it.
  if (view) stage.scrollTop = pageY * scale - inStageY
  else frame.contentWindow?.scrollBy(0, pageY - inStageY / scale)
}

function zoomWithWheel(event: WheelEvent, x: number, y: number) {
  if (!event.ctrlKey) return
  event.preventDefault()
  setZoom(scale * Math.exp(-event.deltaY * 0.0015), x, y)
}

// Dragging with the middle mouse button pulls the page along. surface is the pane or the page in it, which get their
// own mouse events.
function dragToScroll(surface: HTMLElement) {
  surface.addEventListener('mousedown', (event) => {
    // Otherwise the browser starts its own scrolling.
    if (event.button === 1) event.preventDefault()
  })
  surface.addEventListener('auxclick', (event) => event.preventDefault())
  surface.addEventListener('pointerdown', (down) => {
    if (down.button !== 1) return
    const scrollers = surface === stage ? [] : scrollersAround(down.target as Element)
    surface.setPointerCapture(down.pointerId)
    surface.setAttribute('data-ide-dragging', '')

    // Positions on the screen, as those in the page shift along with it.
    let last = { x: down.screenX, y: down.screenY }
    const rest = { x: 0, y: 0 }
    surface.onpointermove = (move) => {
      rest.x += last.x - move.screenX
      rest.y += last.y - move.screenY
      last = { x: move.screenX, y: move.screenY }
      for (const element of scrollers) scrollWithin(element, rest, scale)
      if (zoom) scrollWithin(stage, rest, 1)
      // Less than a pixel is kept for the next move; the rest is past the edge.
      if (Math.abs(rest.x) >= 1) rest.x = 0
      if (Math.abs(rest.y) >= 1) rest.y = 0
    }
    surface.onpointerup = surface.onpointercancel = () => {
      surface.onpointermove = surface.onpointerup = surface.onpointercancel = null
      surface.removeAttribute('data-ide-dragging')
    }
  })
}

// Scrolls as far as it goes and takes that off the distance, which is in pixels on the screen.
function scrollWithin(element: Element, distance: { x: number; y: number }, elementScale: number) {
  const { scrollLeft, scrollTop } = element
  element.scrollLeft += distance.x / elementScale
  element.scrollTop += distance.y / elementScale
  distance.x -= (element.scrollLeft - scrollLeft) * elementScale
  distance.y -= (element.scrollTop - scrollTop) * elementScale
}

// What can scroll on the page at an element, from the inside out.
function scrollersAround(element: Element) {
  const page = frame.contentDocument!
  const found: Element[] = []
  for (let current: Element | null = element; current && current !== page.body && current !== page.documentElement; current = current.parentElement) {
    if (/auto|scroll/.test(page.defaultView!.getComputedStyle(current).overflow)) found.push(current)
  }
  const isFixed = [page.documentElement, page.body].some((root) => /hidden|clip/.test(page.defaultView!.getComputedStyle(root).overflowY))
  return isFixed ? found : [...found, page.documentElement]
}

function fillViewPicker() {
  const own = view && !views.some(({ value }) => value === view) ? [{ label: 'Custom', value: view }] : []
  const options = [...views, ...own].map(({ label, value }) => new Option(value ? `${label} (${value.replace('x', ' x ')})` : label, value))
  viewPicker.replaceChildren(...options, new Option('Other...', customView))
  viewPicker.value = view
}

async function chooseView() {
  let chosen: string | null = viewPicker.value
  if (chosen === customView) {
    const answer = await askText('Aspect ratio or size, like 21:9 or 1600x900', view)
    chosen = answer ? parseView(answer) : null
    if (answer && !chosen) setStatus(`'${answer}' is not an aspect ratio or size`)
  }
  if (chosen !== null) {
    view = chosen
    localStorage.setItem('preview:view', view)
    setZoom(null)
  }
  fillViewPicker()
  editor.focus()
}

// A ratio gets the width of a desktop, or upright that of a phone.
function parseView(text: string) {
  const match = /^\s*(\d+(?:[.,]\d+)?)\s*([:/x×*])\s*(\d+(?:[.,]\d+)?)\s*$/i.exec(text)
  if (!match) return null
  const [first, second] = [match[1], match[3]].map((number) => Number(number.replace(',', '.')))
  if (!first || !second) return null
  const isRatio = match[2] === ':' || match[2] === '/' || first < 100
  const width = isRatio ? (first >= second ? desktopWidth : 390) : first
  const height = isRatio ? (width * second) / first : second
  return width <= 10_000 && height <= 10_000 ? `${Math.round(width)}x${Math.round(height)}` : null
}

// The most that content is enlarged to fill the pane.
const maxFit = 2
const margin = 16

// A chosen screen is shown whole, in the middle. Otherwise the content fills the pane: laid out on a page as wide as a
// desktop, or as the pane for a component, and then enlarged until there is no empty space left beside it.
function fit() {
  if (!stage.clientWidth || !stage.clientHeight) return
  const [screenWidth, screenHeight] = view.split('x').map(Number)
  if (screenWidth && screenHeight) {
    stage.style.background = ''
    scale = zoom ?? Math.min(1, stage.clientWidth / screenWidth, stage.clientHeight / screenHeight)
    place(screenWidth, screenHeight)
    return
  }

  const isPage = !!shown && /^\s*@page\b|\bLayoutComponentBase\b|@Body\b|@RenderBody\b|<body\b/m.test(shown.text)
  const width = isPage ? Math.max(desktopWidth, stage.clientWidth) : stage.clientWidth
  const pageScale = stage.clientWidth / width
  scale = zoom ?? pageScale
  place(width, Math.floor(stage.clientHeight / scale))
  const page = frame.contentDocument
  if (!page?.body) return
  stage.style.background = pageColor(page)
  const content = zoom ? null : contentBox(page)
  if (!content) return

  const contentWidth = content.right - content.left + 2 * margin
  const contentHeight = content.bottom + margin
  // Whole when that is possible at its real size or bigger, and otherwise the page scrolls.
  const fitting = Math.min(maxFit, stage.clientWidth / contentWidth, Math.max(1, stage.clientHeight / contentHeight))
  // In steps, so it does not change with every letter that is typed.
  scale = Math.max(pageScale, Math.floor(fitting * 20) / 20)
  if (scale === pageScale) return
  place(width, Math.floor(stage.clientHeight / scale))
  frame.style.left = `${Math.round((stage.clientWidth - contentWidth * scale) / 2 - (content.left - margin) * scale)}px`
}

// Where there is something to see on the page: text, images and fields, and boxes with a border or a color of their own.
function contentBox(page: Document) {
  const pageWindow = page.defaultView!
  const box = { left: Infinity, right: 0, bottom: 0 }
  const add = (rect: DOMRect) => {
    if (!rect.width || !rect.height || rect.right <= 0) return
    box.left = Math.min(box.left, Math.max(0, rect.left + pageWindow.scrollX))
    box.right = Math.max(box.right, Math.min(page.documentElement.clientWidth, rect.right + pageWindow.scrollX))
    box.bottom = Math.max(box.bottom, rect.bottom + pageWindow.scrollY)
  }

  const range = page.createRange()
  const visit = (element: Element, behind: string) => {
    const style = pageWindow.getComputedStyle(element)
    if (style.display === 'none' || style.visibility === 'hidden') return
    const color = isTransparent(style.backgroundColor) ? behind : style.backgroundColor
    const hasBorder = ['top', 'right', 'bottom', 'left'].some((side) => parseFloat(style.getPropertyValue(`border-${side}-width`)) > 0)
    const isSolid = /^(img|input|button|select|textarea|svg|video|canvas|hr)$/.test(element.localName)
    if (isSolid || (element !== page.body && (color !== behind || hasBorder || style.backgroundImage !== 'none'))) add(element.getBoundingClientRect())
    if (isSolid) return
    for (const node of element.childNodes) {
      if (node.nodeType === Node.ELEMENT_NODE) visit(node as Element, color)
      else if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) {
        range.selectNodeContents(node)
        add(range.getBoundingClientRect())
      }
    }
  }
  visit(page.body, pageColor(page))
  return box.right > box.left ? box : null
}

function isTransparent(color: string) {
  return color === 'transparent' || color === 'rgba(0, 0, 0, 0)'
}

function pageColor(page: Document) {
  const colors = [page.documentElement, page.body].map((element) => page.defaultView!.getComputedStyle(element).backgroundColor)
  return colors.find((color) => !isTransparent(color)) ?? 'rgb(255, 255, 255)'
}

function place(width: number, height: number) {
  stage.classList.toggle('zoomed', zoom !== null)
  if (!zoom) stage.scrollTo(0, 0)
  zoomLevel.textContent = `${Math.round(scale * 100)}%`
  frame.style.width = `${width}px`
  frame.style.height = `${height}px`
  frame.style.left = `${Math.max(0, Math.round((stage.clientWidth - width * scale) / 2))}px`
  frame.style.transform = `scale(${scale})`
}

// file: see RazorPage.files.
function elementsAt(text: string, offset: number, file: number): Element[] {
  if (inCodeBlock(text.slice(0, offset))) return []
  const page = frame.contentDocument!
  for (let element = elementAround(text, offset); element; element = element.parent) {
    // More than one in a @foreach over a list.
    const found = [...page.querySelectorAll(`[${startAttribute}="${file ? `${file}:` : ''}${element.start}"]`)]
    if (found.length) return found
  }
  return []
}

// A component has no box itself, what is in it does.
function withBox(element: Element): Element[] {
  return element.getClientRects().length ? [element] : [...element.children].flatMap(withBox)
}

function elementsOf(selector: string | null) {
  const plain = selector && withoutStates(selector)
  if (!plain) return []
  try {
    return [...frame.contentDocument!.querySelectorAll(plain)].filter((element) => element.closest('body') && element !== frame.contentDocument!.body)
  } catch {
    return []
  }
}

// Something like an open modal lies over the whole page, so it only shows when the cursor is in it, or when there is
// nothing else on the page.
let overlays: Element[] = []

function findOverlays(page: Document) {
  const pageWindow = page.defaultView!
  overlays = [...page.body.querySelectorAll('*')].filter((element) => {
    if (pageWindow.getComputedStyle(element).position !== 'fixed') return false
    const { width, height } = element.getBoundingClientRect()
    return width * height > (pageWindow.innerWidth * pageWindow.innerHeight) / 2
  })
  if (!overlays.length) return
  for (const overlay of overlays) overlay.setAttribute('data-ide-overlay', '')
  if (contentBox(page)) return
  for (const overlay of overlays) overlay.removeAttribute('data-ide-overlay')
  overlays = []
}

function showOverlaysWith(elements: Element[]) {
  let changed = false
  for (const overlay of overlays) {
    const isWanted = elements.some((element) => overlay.contains(element) || (element.localName === componentTag && element.contains(overlay)))
    if (overlay.hasAttribute('data-ide-overlay') !== isWanted) continue
    overlay.toggleAttribute('data-ide-overlay', !isWanted)
    changed = true
  }
  if (changed) fit()
}

function outline(elements: Element[]) {
  const page = frame.contentDocument!
  for (const element of page.querySelectorAll('[data-ide-active]')) element.removeAttribute('data-ide-active')
  for (const element of elements) element.setAttribute('data-ide-active', '')

  // Not scrollIntoView, which would scroll the app around the frame as well.
  const pageWindow = page.defaultView!
  const boxes = elements.map((element) => element.getBoundingClientRect())
  if (!boxes.length) return
  if (!boxes.some((box) => box.bottom > 0 && box.top < pageWindow.innerHeight)) pageWindow.scrollBy(0, boxes[0].top - pageWindow.innerHeight / 4)

  // Zoomed in, it can be on the page but outside the pane.
  if (!zoom) return
  const box = elements[0].getBoundingClientRect()
  const [left, top] = [frame.offsetLeft + box.left * scale, box.top * scale]
  if (left > stage.scrollLeft + stage.clientWidth || left + box.width * scale < stage.scrollLeft) stage.scrollLeft = left - 20
  if (top > stage.scrollTop + stage.clientHeight || top + box.height * scale < stage.scrollTop) stage.scrollTop = top - 20
}

function goToTag({ path, start }: { path: string; start: number }) {
  openedFrom = shown && path !== shown.path ? shown.path : null
  openDocument(path, start + 1)
}

const maxRules = 12

// Right-click: to the tag, or to one of the CSS rules for the element. The ones that count most are on top: for a class
// or id before those for any element of its kind, and later ones before earlier ones.
function menuFor(element: Element): MenuItem[] {
  if (!shown) return []
  const { path, text, sheets, page } = shown
  const styleBlocks = [...text.matchAll(/(<style\b[^>]*>)([\s\S]*?)<\/style>/gi)].map((match) => ({ path, text: match[2], from: match.index + match[1].length }))

  const rules = [...sheets.map((sheet) => ({ ...sheet, from: 0 })), ...styleBlocks]
    .flatMap((sheet) =>
      ruleHeaders(sheet.text)
        .filter(({ selector }) => matches(element, selector))
        .map(({ selector, offset }) => ({ selector, path: sheet.path, offset: sheet.from + offset, line: lineOf(sheet.from ? text : sheet.text, sheet.from + offset) }))
    )
    .reverse()
  const isOwn = ({ selector }: { selector: string }) => /[.#]/.test(selector)
  const sorted = [...rules.filter(isOwn), ...rules.filter((rule) => !isOwn(rule))]

  const css: MenuItem[] = sorted
    .slice(0, maxRules)
    .map((rule) => ({ label: `${shorten(rule.selector)}   ${fileName(rule.path)}:${rule.line}`, run: () => openDocument(rule.path, rule.offset) }))
  // Inside a component: its own tag, and then the tags of the components it is in.
  const tags = [element]
  for (let outer = element.closest(componentTag); outer; outer = outer.parentElement?.closest(componentTag) ?? null) if (outer !== element) tags.push(outer)
  return [
    ...tags.slice(0, 4).map((tagged) => {
      const { path: file, text: source, start } = tagOf(tagged, page)
      const tag = /^<[^\s>/]+(?:\s+class\s*=\s*"[^"]*")?/.exec(source.slice(start))?.[0] ?? '<'
      return { label: `${shorten(tag)}>   ${fileName(file)}:${lineOf(source, start)}`, run: () => goToTag({ path: file, start }) }
    }),
    'separator',
    ...(css.length ? css : [{ label: 'No CSS rules for this element', run: () => {}, disabled: true }])
  ]
}

function matches(element: Element, selector: string) {
  try {
    return element.matches(withoutStates(selector))
  } catch {
    return false
  }
}

function lineOf(text: string, offset: number) {
  return text.slice(0, offset).split('\n').length
}

function fileName(path: string) {
  return path.split(/[\\/]/).pop()!
}

function shorten(text: string) {
  return text.length > 60 ? `${text.slice(0, 60)}...` : text
}

function listen(page: Document) {
  // Fonts and images come in after the page is drawn, and change how big things are.
  page.fonts.addEventListener('loadingdone', fit)
  page.addEventListener('load', fit, true)

  const tagAt = (event: Event) => (event.target as Element).closest?.(`[${startAttribute}]`) ?? null

  page.addEventListener(
    'wheel',
    (event) => {
      const box = frame.getBoundingClientRect()
      zoomWithWheel(event, box.left + event.clientX * scale, box.top + event.clientY * scale)
    },
    { passive: false }
  )
  dragToScroll(page.documentElement)
  // The keyboard stays with the editor.
  page.addEventListener('mousedown', (event) => {
    event.preventDefault()
    closeContextMenu()
  })
  page.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    const element = tagAt(event)
    const box = frame.getBoundingClientRect()
    if (element) showContextMenu(box.left + event.clientX * scale, box.top + event.clientY * scale, menuFor(element), windowOf(pane))
  })
  page.addEventListener('click', (event) => {
    event.preventDefault()
    const element = tagAt(event)
    if (!element || !shown) return
    goToTag(tagOf(element, shown.page))
  })
  page.addEventListener('mouseover', (event) => {
    page.querySelector('[data-ide-hover]')?.removeAttribute('data-ide-hover')
    tagAt(event)?.setAttribute('data-ide-hover', '')
  })
  page.documentElement.addEventListener('mouseleave', () => page.querySelector('[data-ide-hover]')?.removeAttribute('data-ide-hover'))
}
