import { editor, monaco } from '../editor'
import { showContextMenu } from './contextMenu'
import { fileIcon, icons } from './icons'

// A tab that is not a file. Its element stays where it is in the document, as an iframe that is moved loads again.
export interface Page {
  title: string
  icon: string
  element: HTMLElement
  onShow: () => void
  // Closed by the person, not because another workspace was opened.
  onClose: () => void
}

interface Tab {
  // For a page, its id.
  path: string
  page?: Page
  // Opened with a single click in the explorer: the next one takes its place, until it is kept.
  preview?: boolean
  viewState: monaco.editor.ICodeEditorViewState | null
  // Alternative version id at load or last save; different means unsaved changes.
  savedVersion: number
}

export interface TabEvents {
  onActivate: (path: string) => void | Promise<void>
  onClose: (path: string) => void
  // The order changed by dragging.
  onReorder: () => void
}

const element = document.getElementById('tabs')!
const editorArea = document.getElementById('editor-area')!
const tabs: Tab[] = []
let active: string | null = null
// The file in the editor, also while a page is in front of it.
let lastFile: string | null = null
let events: TabEvents = { onActivate: () => {}, onClose: () => {}, onReorder: () => {} }

export function initTabs(handlers: TabEvents) {
  events = handlers
  // Typing in a preview keeps it.
  editor.onDidChangeModelContent(() => {
    const tab = tabs.find((t) => t.path === active)
    if (tab?.preview) tab.preview = false
    render()
  })
}

// Only the files.
export function openPaths() {
  return tabs.filter((t) => !t.page).map((t) => t.path)
}

export function isPageActive() {
  return tabs.some((t) => t.path === active && t.page)
}

export function lastActiveFile() {
  return lastFile
}

// Pages come first, without switching to it.
export function addPage(id: string, page: Page) {
  if (tabs.some((t) => t.path === id)) return
  tabs.unshift({ path: id, page, viewState: null, savedVersion: 0 })
  render()
}

// The editor keeps its file, out of sight.
export function showPage(id: string) {
  const tab = tabs.find((t) => t.path === id)
  if (!tab?.page || active === id) return
  leave()
  active = id
  editorArea.classList.add('page-open')
  tab.page.element.classList.remove('collapsed')
  render()
  tab.page.onShow()
}

function hidePages() {
  if (!editorArea.classList.contains('page-open')) return
  editorArea.classList.remove('page-open')
  for (const tab of tabs) tab.page?.element.classList.add('collapsed')
  editor.layout()
}

export function activeTab() {
  return active
}

// The file you leave keeps where you were.
function leave() {
  const current = tabs.find((t) => t.path === active)
  if (current && !current.page) current.viewState = editor.saveViewState()
}

// Shows the model of the path in the editor, adding a tab for it when there is none. preview true opens it in
// the preview tab (taking the place of the file that was there), false keeps it; left out, a tab stays what it is
// and a new one is kept.
export function showTab(path: string, model: monaco.editor.ITextModel, preview?: boolean) {
  const existing = tabs.find((t) => t.path === path)
  if (existing && preview === false) existing.preview = false
  if (active === path && editor.getModel() === model) return render()

  leave()
  hidePages()

  let tab = existing
  if (!tab) {
    tab = { path, viewState: null, savedVersion: model.getAlternativeVersionId(), preview: preview === true }
    const replaced = preview ? tabs.findIndex((t) => t.preview) : -1
    if (replaced >= 0) tabs.splice(replaced, 1, tab)
    else tabs.push(tab)
  }

  editor.setModel(model)
  if (tab.viewState) editor.restoreViewState(tab.viewState)
  active = path
  lastFile = path
  render()
}

// A tab next to the others without switching to it.
export function addTab(path: string, model: monaco.editor.ITextModel) {
  if (tabs.some((t) => t.path === path)) return
  tabs.push({ path, viewState: null, savedVersion: model.getAlternativeVersionId() })
  render()
}

export function closeTab(path: string) {
  const index = tabs.findIndex((t) => t.path === path)
  if (index < 0) return

  const [closed] = tabs.splice(index, 1)
  if (path === lastFile) lastFile = null
  // The model is kept, so unsaved changes are still there when the file is opened again.
  if (active === path) {
    active = null
    if (closed.page) {
      closed.page.element.classList.add('collapsed')
      hidePages()
    }
    const next = (closed.page && tabs.find((t) => t.path === lastFile)) ?? tabs[index] ?? tabs[index - 1]
    if (next) events.onActivate(next.path)
    else editor.setModel(null)
  }
  closed.page?.onClose()
  events.onClose(path)
  render()
}

// Another workspace: every tab goes, without opening a next one.
export function closeAllTabs() {
  hidePages()
  tabs.splice(0)
  active = null
  lastFile = null
  editor.setModel(null)
  render()
}

export function isOpen(path: string) {
  return tabs.some((t) => t.path === path)
}

export function dirtyPaths() {
  return tabs
    .filter((tab) => {
      const model = monaco.editor.getModel(monaco.Uri.file(tab.path))
      return model !== null && model.getAlternativeVersionId() !== tab.savedVersion
    })
    .map((tab) => tab.path)
}

export function markSaved(path: string) {
  const tab = tabs.find((t) => t.path === path)
  const model = monaco.editor.getModel(monaco.Uri.file(path))
  if (tab && model) tab.savedVersion = model.getAlternativeVersionId()
  if (tab) tab.preview = false
  render()
}

function render() {
  element.replaceChildren(
    ...tabs.map((tab) => {
      const name = tab.page?.title ?? tab.path.split(/[\\/]/).pop()!
      const model = tab.page ? null : monaco.editor.getModel(monaco.Uri.file(tab.path))
      const dirty = model !== null && model.getAlternativeVersionId() !== tab.savedVersion

      const item = document.createElement('div')
      item.className = `tab${tab.path === active ? ' active' : ''}${dirty ? ' dirty' : ''}${tab.preview ? ' preview' : ''}`
      item.title = tab.page?.title ?? tab.path
      item.innerHTML = `<span class="icon">${tab.page?.icon ?? fileIcon(name)}</span><span class="label"></span><span class="close">${icons.close}</span>`
      item.querySelector('.label')!.textContent = dirty ? `${name} •` : name

      item.onmousedown = (e) => {
        if (e.button === 1) {
          e.preventDefault()
          closeTab(tab.path)
        }
      }
      item.dataset.path = tab.path
      item.onpointerdown = (e) => {
        if (e.button === 0 && !(e.target as HTMLElement).closest('.close')) drag(e, item)
      }
      item.ondblclick = () => {
        tab.preview = false
        render()
      }
      item.oncontextmenu = (e) => {
        e.preventDefault()
        showTabMenu(tab.path, e.clientX, e.clientY)
      }
      item.onclick = (e) => {
        if (justDragged) {
          justDragged = false
          return
        }
        if ((e.target as HTMLElement).closest('.close')) closeTab(tab.path)
        else events.onActivate(tab.path)
      }
      return item
    })
  )
  element.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

// Dragging a tab: it stays in the bar and follows the pointer sideways, and the order changes as it passes the
// middle of a neighbour, the way browser tabs move.
let justDragged = false

function drag(down: PointerEvent, item: HTMLElement) {
  const startX = down.clientX
  const grab = down.clientX - item.getBoundingClientRect().left
  let dragging = false
  item.setPointerCapture(down.pointerId)

  const onMove = (e: PointerEvent) => {
    if (!dragging && Math.abs(e.clientX - startX) < 4) return
    if (!dragging) {
      dragging = true
      item.classList.add('dragging')
    }

    item.style.transform = ''
    const left = e.clientX - grab
    const previous = item.previousElementSibling as HTMLElement | null
    const next = item.nextElementSibling as HTMLElement | null
    if (next && left + item.offsetWidth > middle(next)) element.insertBefore(next, item)
    else if (previous && left < middle(previous)) element.insertBefore(item, previous)

    // Kept within the bar.
    const bar = element.getBoundingClientRect()
    const clamped = Math.min(Math.max(left, bar.left), bar.right - item.offsetWidth)
    item.style.transform = `translateX(${clamped - item.getBoundingClientRect().left}px)`
  }

  const onUp = () => {
    item.removeEventListener('pointermove', onMove)
    item.releasePointerCapture(down.pointerId)
    if (!dragging) return

    justDragged = true
    item.classList.remove('dragging')
    item.style.transform = ''
    const order = [...element.children].map((child) => (child as HTMLElement).dataset.path)
    tabs.sort((a, b) => order.indexOf(a.path) - order.indexOf(b.path))
    render()
    events.onReorder()
  }

  item.addEventListener('pointermove', onMove)
  item.addEventListener('pointerup', onUp, { once: true })
  item.addEventListener('pointercancel', onUp, { once: true })
}

function middle(tab: HTMLElement) {
  const bounds = tab.getBoundingClientRect()
  return bounds.left + bounds.width / 2
}

function showTabMenu(path: string, x: number, y: number) {
  const index = tabs.findIndex((t) => t.path === path)
  // A page only closes by itself.
  const files = (some: Tab[]) => some.filter((t) => !t.page).map((t) => t.path)
  const others = files(tabs.filter((t) => t.path !== path))
  const left = files(tabs.slice(0, index))
  const right = files(tabs.slice(index + 1))

  showContextMenu(x, y, [
    { label: 'Close', run: () => closeTab(path) },
    { label: 'Close others', run: () => closeKeeping(path, others), disabled: others.length === 0 },
    { label: 'Close all', run: () => files(tabs).reverse().forEach(closeTab) },
    'separator',
    { label: 'Close all to the left', run: () => closeKeeping(path, left), disabled: left.length === 0 },
    { label: 'Close all to the right', run: () => closeKeeping(path, right), disabled: right.length === 0 }
  ])
}

// Closes paths while the clicked tab stays: it becomes the active one first if the active tab is among those going.
async function closeKeeping(keep: string, paths: string[]) {
  if (active && paths.includes(active)) await events.onActivate(keep)
  for (const path of paths) closeTab(path)
}
