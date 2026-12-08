import { activateEditor, createEditor, disposeEditor, editor, monaco, onEditor } from '../editor'
import { arrange, dropSide, groupsIn, halfOf, insertBeside, moveSash, remove, type Box, type Layout, type Sash, type Side } from '../layout'
import { activeWindow, onUnload, openWindow, windowsInFront, type Bounds } from '../windows'
import { showContextMenu, type MenuItem } from './contextMenu'
import { fileIcon, icons } from './icons'

// The tabs, in groups: a bar of tabs with below it an editor of its own, or a page. The groups of a window are divided
// over it as its layout says (layout.ts), and a tab can be dragged to another place in its bar, to another group, beside
// a group, or out of the window to one of its own.

// A tab that is not a file. There is one of it, in one group at a time.
export interface Page {
  title: string
  icon: string
  element: HTMLElement
  onShow: () => void
  // Closed by the person, not because another workspace was opened.
  onClose: () => void
}

interface Tab {
  // A file, or the id of a page.
  path: string
  page?: Page
  // Opened with a single click in the explorer: the next one takes its place, until it is kept.
  preview?: boolean
  viewState: monaco.editor.ICodeEditorViewState | null
}

interface Group {
  id: number
  screen: Screen
  element: HTMLElement
  bar: HTMLElement
  content: HTMLElement
  // Made when the first file comes in.
  editorHost: HTMLElement
  editor: monaco.editor.IStandaloneCodeEditor | null
  tabs: Tab[]
  active: string | null
  // Higher is used later.
  used: number
}

// A window with its groups.
interface Screen {
  window: Window
  root: HTMLElement
  layout: Layout
  sashes: HTMLElement[]
}

export interface TabEvents {
  onActivate: (path: string) => void | Promise<void>
  // The tabs, their order or the layout changed.
  onChange: () => void
  // Another file came in front, in the group you are in or by going to another group.
  onFile: (path: string | null) => void
}

const groups = new Map<number, Group>()
const screens = new Map<Window, Screen>()
// Alternative version id of a file at load or last save; different means unsaved changes.
const savedVersions = new Map<string, number>()
const pages = new Map<string, Page>()
let nextGroup = 1
let uses = 0
let events: TabEvents = { onActivate: () => {}, onChange: () => {}, onFile: () => {} }

// While everything is taken down or put back, nothing in between is worth remembering.
let isRebuilding = false

function changed() {
  if (!isRebuilding) events.onChange()
}

const mainScreen = createScreen(window, document.getElementById('layout')!)
// The group you are in, and the last one that had a file in front: the one whose editor is the editor.
let current = mainScreen.group
let currentFile = mainScreen.group
showEditor(current)
activateEditor(current.editor!)

export function initTabs(handlers: TabEvents) {
  events = handlers
  onEditor((source) =>
    source.onDidChangeModelContent(() => {
      // Typing in a preview keeps it.
      const tab = source === editor ? activeTabOf(currentFile) : undefined
      if (tab?.preview) tab.preview = false
      const group = [...groups.values()].find((candidate) => candidate.editor === source)
      const path = group && pathInEditor(group)
      if (path) groupsOf(path).forEach(renderBar)
    })
  )
  onUnload(() => events.onChange())
}

// ---- Asking about tabs

function activeTabOf(group: Group) {
  return group.tabs.find((tab) => tab.path === group.active)
}

const groupsOf = (path: string) => [...groups.values()].filter((group) => group.tabs.some((tab) => tab.path === path))

// The files, each once.
export function openPaths() {
  return [...new Set([...groups.values()].flatMap((group) => group.tabs.filter((tab) => !tab.page).map((tab) => tab.path)))]
}

export function isOpen(path: string) {
  return groupsOf(path).length > 0
}

export function activeTab() {
  return current.active
}

// The file in the editor, null when a page is in front of it.
export function activeFile() {
  const tab = activeTabOf(currentFile)
  return tab && !tab.page ? tab.path : null
}

// The file in the editor, also behind a page.
export function fileInEditor() {
  return pathInEditor(currentFile)
}

export function isPageShown(id: string) {
  return groupsOf(id).some((group) => group.active === id)
}

function isDirty(path: string) {
  const model = monaco.editor.getModel(monaco.Uri.file(path))
  return model !== null && savedVersions.has(path) && model.getAlternativeVersionId() !== savedVersions.get(path)
}

export function dirtyPaths() {
  return openPaths().filter(isDirty)
}

export function markSaved(path: string) {
  const model = monaco.editor.getModel(monaco.Uri.file(path))
  if (model) savedVersions.set(path, model.getAlternativeVersionId())
  for (const group of groupsOf(path)) {
    group.tabs.find((tab) => tab.path === path)!.preview = false
    renderBar(group)
  }
}

// A file that is gone, or has another name.
export function forgetSaved(path: string) {
  savedVersions.delete(path)
}

// ---- Opening and closing

// Where a file goes that is not open yet: the group with files used last in the window you are in, or else in any window.
function groupForFiles() {
  const recent = [...groups.values()].sort((a, b) => b.used - a.used)
  const hasRoom = (group: Group) => group.tabs.length === 0 || group.tabs.some((tab) => !tab.page)
  return recent.find((group) => group.screen.window === activeWindow() && hasRoom(group)) ?? recent.find(hasRoom) ?? mainGroup()
}

function mainGroup() {
  return groups.get(groupsIn(mainScreen.screen.layout)[0])!
}

// Shows the model of the path in an editor: where it is open already, or else with a new tab. preview true opens it in
// the preview tab (taking the place of the file that was there), false keeps it; left out, a tab stays what it is
// and a new one is kept.
export function showTab(path: string, model: monaco.editor.ITextModel, preview?: boolean) {
  const open = groupsOf(path).sort((a, b) => b.used - a.used)
  const group = open.find((candidate) => candidate === currentFile) ?? open[0] ?? groupForFiles()

  let tab = group.tabs.find((candidate) => candidate.path === path)
  if (tab && preview === false) tab.preview = false
  if (!tab) {
    tab = newTab(path, model, preview === true)
    const replaced = preview ? group.tabs.findIndex((candidate) => candidate.preview) : -1
    if (replaced >= 0) group.tabs.splice(replaced, 1, tab)
    else group.tabs.push(tab)
  }
  show(group, path)
  activate(group)
  if (!group.screen.window.document.hasFocus()) group.screen.window.focus()
}

function newTab(path: string, model: monaco.editor.ITextModel, preview = false): Tab {
  if (!savedVersions.has(path)) savedVersions.set(path, model.getAlternativeVersionId())
  return { path, viewState: null, preview }
}

// A tab next to the others without switching to it.
export function addTab(path: string, model: monaco.editor.ITextModel) {
  if (isOpen(path)) return
  const group = groupForFiles()
  group.tabs.push(newTab(path, model))
  renderBar(group)
  changed()
}

// A page comes first in the group with files, without switching to it.
export function addPage(id: string, page: Page) {
  pages.set(id, page)
  if (isOpen(id)) return
  const group = groupForFiles()
  group.tabs.unshift({ path: id, page, viewState: null })
  place(page, group)
  renderBar(group)
  changed()
}

export function showPage(id: string) {
  const group = groupsOf(id)[0]
  if (!group) return
  show(group, id)
  activate(group)
  if (!group.screen.window.document.hasFocus()) group.screen.window.focus()
}

// Puts a tab of the group in front, in that group.
function show(group: Group, path: string) {
  const before = activeTabOf(group)
  const tab = group.tabs.find((candidate) => candidate.path === path)
  if (!tab) return
  if (before !== tab) leave(group)

  group.active = path
  for (const other of group.tabs) other.page?.element.classList.toggle('collapsed', other !== tab)
  group.editorHost.classList.toggle('collapsed', Boolean(tab.page))
  if (tab.page) tab.page.onShow()
  else {
    const target = showEditor(group)
    const model = monaco.editor.getModel(monaco.Uri.file(path))
    if (target.getModel() !== model) {
      target.setModel(model)
      if (tab.viewState) target.restoreViewState(tab.viewState)
    }
  }
  renderBar(group)
  changed()
}

function showEditor(group: Group) {
  group.editor ??= createEditor(group.editorHost)
  group.editorHost.classList.remove('collapsed')
  layOutEditor(group)
  return group.editor
}

// The file you leave keeps where you were.
function leave(group: Group) {
  const tab = activeTabOf(group)
  if (tab && !tab.page && group.editor) tab.viewState = group.editor.saveViewState()
}

// Makes it the group you are in.
function activate(group: Group) {
  group.used = ++uses
  const tab = activeTabOf(group)
  const before = current
  current = group
  if (group.editor && (!tab?.page || group === currentFile)) {
    const isOther = currentFile !== group
    currentFile = group
    activateEditor(group.editor)
    if (isOther) changed()
  }
  if (before !== group) for (const each of [before, group]) each.element.classList.toggle('active', each === group)
  group.element.classList.add('active')
  events.onFile(activeFile())
}

// From every group it is in, or from one.
export function closeTab(path: string, from?: Group) {
  for (const group of from ? [from] : groupsOf(path)) {
    const closed = takeOut(group, path)
    if (closed?.page && !isOpen(path)) {
      pages.delete(path)
      closed.page.element.remove()
      closed.page.onClose()
    }
  }
  changed()
}

export function closeActiveTab() {
  if (current.active) closeTab(current.active, current)
}

// The group shows its next tab, or goes when there is none. The model is kept, so unsaved changes are still there when
// the file is opened again.
function takeOut(group: Group, path: string) {
  const index = group.tabs.findIndex((tab) => tab.path === path)
  if (index < 0) return null
  if (group.active === path) leave(group)
  const [tab] = group.tabs.splice(index, 1)

  if (group.active === path) {
    group.active = null
    // After a page back to the file that is behind it.
    const behind = tab.page ? group.tabs.find((other) => !other.page && other.path === pathInEditor(group)) : undefined
    const next = behind ?? group.tabs[index] ?? group.tabs[index - 1]
    if (next) {
      show(group, next.path)
      if (group === currentFile || group === current) activate(group)
    } else {
      group.editor?.setModel(null)
      if (!removeGroup(group) && group === currentFile) events.onFile(null)
    }
  }

  // Behind a page it is still in the editor; another file that is open here comes in its place.
  if (!tab.page && groups.has(group.id) && group.editor && group.editor.getModel() === monaco.editor.getModel(monaco.Uri.file(path))) {
    const other = group.tabs.slice(index).find((candidate) => !candidate.page) ?? group.tabs.filter((candidate) => !candidate.page).at(-1)
    group.editor.setModel(other ? monaco.editor.getModel(monaco.Uri.file(other.path)) : null)
    if (other?.viewState) group.editor.restoreViewState(other.viewState)
  }
  renderBar(group)
  return tab
}

function pathInEditor(group: Group) {
  const model = group.editor?.getModel()
  if (!model) return null
  return group.tabs.find((tab) => !tab.page && model === monaco.editor.getModel(monaco.Uri.file(tab.path)))?.path ?? null
}

// Another workspace: every tab goes, and every window but the main one.
export function closeAllTabs() {
  isRebuilding = true
  for (const page of pages.values()) page.element.remove()
  pages.clear()
  savedVersions.clear()
  for (const group of groups.values()) {
    group.tabs = []
    group.active = null
    group.editor?.setModel(null)
  }
  const keep = mainGroup()
  for (const group of [...groups.values()]) if (group !== keep) removeGroup(group)
  showEditor(keep)
  renderBar(keep)
  activate(keep)
  isRebuilding = false
}

// ---- Groups and windows

function createGroup(screen: Screen): Group {
  // In its own document from the start, as Monaco looks at that.
  const page = screen.window.document
  const element = page.createElement('section')
  element.className = 'tab-group'
  const bar = page.createElement('div')
  bar.className = 'tabs'
  const content = page.createElement('div')
  content.className = 'group-content'
  const editorHost = page.createElement('div')
  editorHost.className = 'editor-host'
  content.append(editorHost)
  element.append(bar, content)
  screen.root.append(element)

  const group: Group = { id: nextGroup++, screen, element, bar, content, editorHost, editor: null, tabs: [], active: null, used: 0 }
  groups.set(group.id, group)
  // Before Monaco and the page see it, so what they do is about the right group.
  element.addEventListener('pointerdown', () => groups.has(group.id) && current !== group && activate(group), true)
  element.addEventListener('focusin', () => groups.has(group.id) && current !== group && activate(group))
  return group
}

function createScreen(target: Window, root: HTMLElement) {
  const screen: Screen = { window: target, root, layout: 0, sashes: [] }
  screens.set(target, screen)
  const group = createGroup(screen)
  screen.layout = group.id
  // The observer of the window itself, as another one sleeps while its own window is not visible.
  const observer = new (target as Window & typeof globalThis).ResizeObserver(() => arrangeScreen(screen))
  observer.observe(root)
  return { screen, group }
}

// false for the last group of the main window, which stays, empty.
function removeGroup(group: Group) {
  const { screen } = group
  const layout = remove(screen.layout, group.id)
  if (layout === null && screen === mainScreen.screen) return false

  groups.delete(group.id)
  if (layout === null) {
    screens.delete(screen.window)
    const { window: target } = screen
    // After this, as it can be the window the pointer is in right now.
    setTimeout(() => target.close())
  } else {
    screen.layout = layout
    arrangeScreen(screen)
  }

  const next = [...groups.values()].sort((a, b) => Number(b.screen === screen) - Number(a.screen === screen) || b.used - a.used)
  if (currentFile === group) {
    currentFile = next.find((other) => other.editor && pathInEditor(other)) ?? next.find((other) => other.editor) ?? mainGroup()
    activateEditor(showEditorOf(currentFile))
  }
  if (group.editor) disposeEditor(group.editor)
  group.element.remove()
  if (current === group) activate(next[0])
  return true
}

// Without bringing it in front of a page.
function showEditorOf(group: Group) {
  group.editor ??= createEditor(group.editorHost)
  return group.editor
}

// A window of its own for a tab.
function createWindowGroup(bounds: Bounds) {
  let screen: Screen | null = null
  const target = openWindow(bounds, () => screen && bringBack(screen))
  if (!target) return null
  const root = target.document.createElement('div')
  root.className = 'layout'
  target.document.body.append(root)
  const created = createScreen(target, root)
  screen = created.screen
  return created.group
}

// A window that is closed gives its tabs back to the main one, so nothing that is open gets lost with it.
function bringBack(screen: Screen) {
  if (!screens.has(screen.window)) return
  const target = [...groups.values()].filter((group) => group.screen === mainScreen.screen).sort((a, b) => b.used - a.used)[0]
  const leaving = groupsIn(screen.layout).map((id) => groups.get(id)!)
  const inFront = leaving.map((group) => group.active)
  for (const group of leaving) {
    leave(group)
    for (const tab of group.tabs) {
      if (!target.tabs.some((other) => other.path === tab.path)) target.tabs.push(tab)
      if (tab.page) place(tab.page, target)
    }
    group.tabs = []
    group.active = null
  }
  screens.delete(screen.window)
  for (const group of leaving) {
    groups.delete(group.id)
    if (currentFile === group) currentFile = target
    if (current === group) current = target
  }
  const next = target.active ?? inFront[0]
  activateEditor(showEditorOf(currentFile))
  for (const group of leaving) if (group.editor) disposeEditor(group.editor)
  if (next) show(target, next)
  activate(target)
  renderBar(target)
  changed()
}

function place(page: Page, group: Group) {
  // tab-page: hidden while another tab of the group is in front, whatever the page's own styling says (style.css).
  page.element.classList.add('tab-page', 'collapsed')
  // Within a document an iframe can move without loading again.
  const content = group.content as HTMLElement & { moveBefore?: (node: Node, child: Node | null) => void }
  if (content.moveBefore && page.element.isConnected && page.element.ownerDocument === content.ownerDocument) content.moveBefore(page.element, null)
  else content.append(page.element)
}

function arrangeScreen(screen: Screen) {
  const { clientWidth: width, clientHeight: height } = screen.root
  if (!width || !height) return
  const { groups: boxes, sashes } = arrange(screen.layout, { x: 0, y: 0, width, height })
  for (const [id, box] of boxes) {
    const group = groups.get(id)
    if (!group) continue
    setBox(group.element, box)
    // A line between groups, not along the edge of the window.
    group.element.classList.toggle('line-left', box.x > 0)
    group.element.classList.toggle('line-top', box.y > 0)
    layOutEditor(group)
  }

  while (screen.sashes.length > sashes.length) screen.sashes.pop()!.remove()
  sashes.forEach((sash, index) => {
    const element = (screen.sashes[index] ??= screen.root.appendChild(screen.window.document.createElement('div')))
    element.className = `sash ${sash.direction}`
    setBox(element, sash.box)
    element.onpointerdown = (down) => dragSash(down, element, screen, sash)
    element.ondblclick = () => {
      sash.split.sizes = sash.split.sizes.map(() => 1 / sash.split.sizes.length)
      arrangeScreen(screen)
      changed()
    }
  })
}

function setBox(element: HTMLElement, box: Box) {
  element.style.left = `${box.x}px`
  element.style.top = `${box.y}px`
  if (box.width) element.style.width = `${box.width}px`
  else element.style.removeProperty('width')
  if (box.height) element.style.height = `${box.height}px`
  else element.style.removeProperty('height')
}

function layOutEditor(group: Group) {
  const { clientWidth: width, clientHeight: height } = group.editorHost
  if (width && height) group.editor?.layout({ width, height })
}

function dragSash(down: PointerEvent, element: HTMLElement, screen: Screen, sash: Sash) {
  if (down.button !== 0) return
  down.preventDefault()
  element.setPointerCapture(down.pointerId)
  element.classList.add('dragging')
  const page = screen.window.document.body
  const isRow = sash.direction === 'row'
  page.classList.add(isRow ? 'resizing-x' : 'resizing-y')

  // Where the split starts, from where this border is now.
  const share = sash.split.sizes.slice(0, sash.index + 1).reduce((sum, size) => sum + size, 0)
  const start = (isRow ? down.clientX : down.clientY) - share * sash.length
  element.onpointermove = (move) => {
    moveSash(sash, (isRow ? move.clientX : move.clientY) - start)
    arrangeScreen(screen)
    element.classList.add('dragging')
  }
  element.onpointerup = element.onpointercancel = () => {
    element.onpointermove = element.onpointerup = element.onpointercancel = null
    element.classList.remove('dragging')
    page.classList.remove('resizing-x', 'resizing-y')
    changed()
  }
}

// ---- Moving tabs

type Target =
  // In the bar of a group, before the tab at the index; or at the end of the group.
  | { kind: 'group'; group: Group; index?: number }
  | { kind: 'side'; group: Group; side: Side }
  | { kind: 'window'; bounds: Bounds }

// copy: the tab also stays where it is, for a file.
function moveTab(from: Group, path: string, target: Target, copy = false) {
  const tab = from.tabs.find((candidate) => candidate.path === path)
  if (!tab) return
  const isOnly = from.tabs.length === 1 && !copy
  // Beside itself, or out of a window it has for itself, is where it is already.
  if (isOnly && target.kind === 'side' && target.group === from) return
  if (target.kind === 'group' && target.group === from && target.index === undefined) return
  if (isOnly && target.kind === 'window' && from.screen !== mainScreen.screen && typeof from.screen.layout === 'number') {
    from.screen.window.moveTo(target.bounds.x, target.bounds.y)
    return
  }

  if (target.kind === 'group' && target.group === from) {
    const index = from.tabs.indexOf(tab)
    const to = target.index!
    from.tabs.splice(index, 1)
    from.tabs.splice(to > index ? to - 1 : to, 0, tab)
    renderBar(from)
    changed()
    return
  }

  const group = target.kind === 'group' ? target.group : target.kind === 'side' ? groupBeside(target.group, target.side) : createWindowGroup(target.bounds)
  if (!group) return

  if (from.active === path) leave(from)
  const isThere = group.tabs.some((other) => other.path === path)
  if (!isThere) {
    const index = target.kind === 'group' && target.index !== undefined ? target.index : group.tabs.length
    group.tabs.splice(index, 0, { ...tab, preview: false })
  }
  if (tab.page) place(tab.page, group)
  if (!copy || tab.page) takeOut(from, path)
  show(group, path)
  activate(group)
  if (tab.page) return
  group.editor?.focus()
}

function groupBeside(group: Group, side: Side) {
  const { screen } = group
  const added = createGroup(screen)
  screen.layout = insertBeside(screen.layout, group.id, side, added.id)
  arrangeScreen(screen)
  return added
}

// ---- The bar

// While a tab is dragged its bar stays as it is: the element under the pointer may not go.
let dragged: HTMLElement | null = null

function renderBar(group: Group) {
  if (dragged && group.bar.contains(dragged)) return
  group.bar.replaceChildren(...group.tabs.map((tab) => tabElement(group, tab)))
  group.bar.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  const title = titleOf(activeTabOf(group))
  if (group.screen !== mainScreen.screen && title) group.screen.window.document.title = title
}

function titleOf(tab: Tab | undefined) {
  return tab?.page?.title ?? tab?.path.split(/[\\/]/).pop() ?? ''
}

function tabElement(group: Group, tab: Tab) {
  const name = titleOf(tab)
  const dirty = !tab.page && isDirty(tab.path)
  const item = group.bar.ownerDocument.createElement('div')
  item.className = `tab${tab.path === group.active ? ' active' : ''}${dirty ? ' dirty' : ''}${tab.preview ? ' preview' : ''}`
  item.title = tab.page?.title ?? tab.path
  item.innerHTML = `<span class="icon">${tab.page?.icon ?? fileIcon(name)}</span><span class="label"></span><span class="close">${icons.close}</span>`
  item.querySelector('.label')!.textContent = dirty ? `${name} •` : name

  const isClose = (e: Event) => (e.target as HTMLElement).closest('.close') !== null
  item.onmousedown = (e) => {
    if (e.button !== 1) return
    e.preventDefault()
    closeTab(tab.path, group)
  }
  item.onpointerdown = (e) => {
    if (e.button === 0 && !isClose(e)) startDrag(e, item, group, tab)
  }
  item.ondblclick = () => {
    tab.preview = false
    renderBar(group)
  }
  item.oncontextmenu = (e) => {
    e.preventDefault()
    showContextMenu(e.clientX, e.clientY, menuFor(group, tab), group.screen.window)
  }
  item.onclick = (e) => {
    if (justDragged) {
      justDragged = false
      return
    }
    if (isClose(e)) closeTab(tab.path, group)
    else {
      // This one, also when the file is open in another group too.
      show(group, tab.path)
      activate(group)
      events.onActivate(tab.path)
    }
  }
  return item
}

function menuFor(group: Group, tab: Tab): MenuItem[] {
  const { path } = tab
  const index = group.tabs.indexOf(tab)
  // A page only closes by itself.
  const files = (some: Tab[]) => some.filter((other) => !other.page).map((other) => other.path)
  const others = files(group.tabs.filter((other) => other !== tab))
  const left = files(group.tabs.slice(0, index))
  const right = files(group.tabs.slice(index + 1))
  const close = (paths: string[]) => paths.forEach((each) => closeTab(each, group))
  const isMain = group.screen === mainScreen.screen
  const isAlone = group.tabs.length === 1
  // A file can be in two groups at once; a page moves.
  const split = (side: Side) => moveTab(group, path, { kind: 'side', group, side }, !tab.page)

  return [
    { label: 'Close', run: () => closeTab(path, group) },
    { label: 'Close others', run: () => close(others), disabled: others.length === 0 },
    { label: 'Close all', run: () => close(files(group.tabs).reverse()) },
    'separator',
    { label: 'Close all to the left', run: () => close(left), disabled: left.length === 0 },
    { label: 'Close all to the right', run: () => close(right), disabled: right.length === 0 },
    'separator',
    { label: 'Split right', run: () => split('right'), disabled: isAlone && Boolean(tab.page) },
    { label: 'Split down', run: () => split('bottom'), disabled: isAlone && Boolean(tab.page) },
    isMain
      ? { label: 'Move to a new window', run: () => moveTab(group, path, { kind: 'window', bounds: boundsFor(group) }) }
      : { label: 'Move to the main window', run: () => moveTab(group, path, { kind: 'group', group: mainGroup() }) }
  ]
}

// ---- Dragging

let justDragged = false

// How far the pointer can leave the bar before the tab comes loose from it.
const looseDistance = 18

// A tab first moves along its bar, and the order changes as it passes the middle of a neighbour, the way browser tabs
// move. Pulled out of the bar it can go to any group in any window, or to a window of its own.
function startDrag(down: PointerEvent, item: HTMLElement, group: Group, tab: Tab) {
  const { bar } = group
  const grab = down.clientX - item.getBoundingClientRect().left
  let isDragging = false
  let target: Target | null = null
  let isLoose = false
  item.setPointerCapture(down.pointerId)

  const alongBar = (e: PointerEvent) => {
    item.style.transform = ''
    const left = e.clientX - grab
    const previous = item.previousElementSibling as HTMLElement | null
    const next = item.nextElementSibling as HTMLElement | null
    if (next && left + item.offsetWidth > middle(next)) bar.insertBefore(next, item)
    else if (previous && left < middle(previous)) bar.insertBefore(item, previous)

    // Kept within the bar.
    const box = bar.getBoundingClientRect()
    const clamped = Math.min(Math.max(left, box.left), box.right - item.offsetWidth)
    item.style.transform = `translateX(${clamped - item.getBoundingClientRect().left}px)`
  }

  const onMove = (e: PointerEvent) => {
    if (!isDragging && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 4) return
    if (!isDragging) {
      isDragging = true
      dragged = item
      item.classList.add('dragging')
    }

    const box = bar.getBoundingClientRect()
    isLoose =
      e.clientY < box.top - looseDistance ||
      e.clientY > box.bottom + looseDistance ||
      e.clientX < box.left - looseDistance ||
      e.clientX > box.right + looseDistance
    item.classList.toggle('loose', isLoose)
    if (!isLoose) {
      target = null
      hideHint()
      alongBar(e)
      return
    }
    item.style.transform = ''
    target = targetAt(e, group)
    showHint(target, e, group, titleOf(tab))
  }

  const finish = (dropped: boolean) => {
    item.removeEventListener('pointermove', onMove)
    item.removeEventListener('pointerup', onUp)
    item.removeEventListener('pointercancel', onCancel)
    group.screen.window.removeEventListener('keydown', onKey, true)
    if (item.hasPointerCapture(down.pointerId)) item.releasePointerCapture(down.pointerId)
    hideHint()
    if (!isDragging) return

    justDragged = true
    // A drop somewhere else is followed by no click.
    setTimeout(() => (justDragged = false))
    dragged = null
    item.classList.remove('dragging', 'loose')
    item.style.transform = ''
    if (dropped && isLoose && target) moveTab(group, tab.path, target)
    else {
      if (dropped) {
        const order = [...bar.children]
        const elements = new Map(group.tabs.map((each) => [each, order.findIndex((child) => (child as HTMLElement).title === (each.page?.title ?? each.path))]))
        group.tabs.sort((a, b) => elements.get(a)! - elements.get(b)!)
        changed()
      }
    }
    if (groups.has(group.id)) renderBar(group)
  }
  const onUp = () => finish(true)
  const onCancel = () => finish(false)
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !isDragging) return
    e.preventDefault()
    e.stopPropagation()
    finish(false)
  }

  item.addEventListener('pointermove', onMove)
  item.addEventListener('pointerup', onUp)
  item.addEventListener('pointercancel', onCancel)
  group.screen.window.addEventListener('keydown', onKey, true)
}

function middle(tab: HTMLElement) {
  const bounds = tab.getBoundingClientRect()
  return bounds.left + bounds.width / 2
}

// What is under the pointer, also in another window: the window the drag started in gets all the events.
function targetAt(e: PointerEvent, from: Group): Target | null {
  for (const target of windowsInFront()) {
    const screen = screens.get(target)
    if (!screen) continue
    const { x, y } = inWindow(e, from.screen.window, target)
    if (x < 0 || y < 0 || x > target.innerWidth || y > target.innerHeight) continue

    for (const id of groupsIn(screen.layout)) {
      const group = groups.get(id)!
      const bar = group.bar.getBoundingClientRect()
      if (contains(bar, x, y)) {
        const index = ([...group.bar.children] as HTMLElement[]).findIndex((child) => x < middle(child))
        return { kind: 'group', group, index: index < 0 ? group.tabs.length : index }
      }
      const content = group.content.getBoundingClientRect()
      if (!contains(content, x, y)) continue
      const side = dropSide(content, x, y)
      return side ? { kind: 'side', group, side } : { kind: 'group', group }
    }
    // The rest of a window, like the explorer, takes no tabs.
    return null
  }
  const size = boundsFor(from)
  return { kind: 'window', bounds: { ...size, x: e.screenX - 60, y: e.screenY - 15 } }
}

function contains(box: DOMRect, x: number, y: number) {
  return x >= box.left && x < box.right && y >= box.top && y < box.bottom
}

function inWindow(e: PointerEvent, source: Window, target: Window) {
  if (source === target) return { x: e.clientX, y: e.clientY }
  const origin = contentOrigin(target)
  return { x: e.screenX - origin.x, y: e.screenY - origin.y }
}

// Where the content of a window starts on the screen: below its title bar, inside its border.
function contentOrigin(target: Window) {
  const border = (target.outerWidth - target.innerWidth) / 2
  return { x: target.screenX + border, y: target.screenY + target.outerHeight - target.innerHeight - border }
}

// The size of the group it comes from, a little off from where that is.
function boundsFor(group: Group): Bounds {
  const { window: target } = group.screen
  const origin = contentOrigin(target)
  const box = group.element.getBoundingClientRect()
  return { x: origin.x + box.left + 40, y: origin.y + box.top + 40, width: Math.max(500, box.width), height: Math.max(350, box.height) }
}

let hint: HTMLElement | null = null
let label: HTMLElement | null = null

// Where the tab would go, and its name at the pointer.
function showHint(target: Target | null, e: PointerEvent, from: Group, name: string) {
  const source = from.screen.window.document
  label ??= Object.assign(source.createElement('div'), { className: 'drag-label' })
  if (label.parentElement !== source.body) source.body.append(label)
  label.textContent = target?.kind === 'window' ? `${name} (new window)` : name
  label.style.transform = `translate(${e.clientX + 12}px, ${e.clientY + 12}px)`

  if (!target || target.kind === 'window') {
    hint?.remove()
    hint = null
    return
  }
  const { screen } = target.group
  const root = screen.root.getBoundingClientRect()
  const relative = (box: Box) => ({ ...box, x: box.x - root.left, y: box.y - root.top })
  hint ??= Object.assign(screen.window.document.createElement('div'), { className: 'drop-hint' })
  if (hint.parentElement !== screen.root) screen.root.append(hint)

  const isInBar = target.kind === 'group' && target.index !== undefined
  hint.classList.toggle('line', isInBar)
  if (isInBar) {
    const bar = target.group.bar.getBoundingClientRect()
    const before = target.group.bar.children[target.index!]
    const last = target.group.bar.lastElementChild
    const x = before?.getBoundingClientRect().left ?? last?.getBoundingClientRect().right ?? bar.left
    setBox(hint, relative({ x, y: bar.top, width: 2, height: bar.height }))
  } else {
    const { left: x, top: y, width, height } = target.group.content.getBoundingClientRect()
    setBox(hint, relative(halfOf({ x, y, width, height }, target.kind === 'side' ? target.side : null)))
  }
}

function hideHint() {
  hint?.remove()
  label?.remove()
  hint = label = null
}

// ---- Remembering

export interface SavedTabs {
  windows: {
    // Not for the main window.
    bounds?: Bounds
    // With numbers into groups.
    layout: Layout
  }[]
  groups: Record<number, { tabs: string[]; active: string | null }>
  current: number
  currentFile: number
}

export function saveTabsState(): SavedTabs {
  const all = [mainScreen.screen, ...[...screens.values()].filter((screen) => screen !== mainScreen.screen)]
  return {
    windows: all.map(({ window: target, layout }) => ({
      layout,
      bounds: target === window ? undefined : { x: target.screenX, y: target.screenY, width: target.innerWidth, height: target.innerHeight }
    })),
    groups: Object.fromEntries([...groups.values()].map((group) => [group.id, { tabs: group.tabs.map((tab) => tab.path), active: group.active }])),
    current: current.id,
    currentFile: currentFile.id
  }
}

// After closeAllTabs. load gives the model of a file, null when it is gone; page gives the page with an id.
export async function restoreTabsState(saved: SavedTabs, load: (path: string) => Promise<monaco.editor.ITextModel | null>, page: (id: string) => Page | null) {
  isRebuilding = true
  try {
    await rebuild(saved, load, page)
  } finally {
    isRebuilding = false
  }
  changed()
}

async function rebuild(saved: SavedTabs, load: (path: string) => Promise<monaco.editor.ITextModel | null>, page: (id: string) => Page | null) {
  const models = new Map<string, monaco.editor.ITextModel | null>()
  for (const path of new Set(Object.values(saved.groups).flatMap((group) => group.tabs))) if (!page(path)) models.set(path, await load(path))

  // Groups without anything left are not made.
  const tabsOf = (id: number) => (saved.groups[id]?.tabs ?? []).filter((path) => page(path) ?? models.get(path))
  const made = new Map<number, Group>()
  const build = (screen: Screen, first: Group, layout: Layout) => {
    let isFirstUsed = false
    const visit = (node: Layout): Layout | null => {
      if (typeof node === 'number') {
        if (tabsOf(node).length === 0) return null
        const group = isFirstUsed ? createGroup(screen) : first
        isFirstUsed = true
        made.set(node, group)
        return group.id
      }
      const kept = node.children.map((child, index) => ({ child: visit(child), size: node.sizes[index] })).filter((entry): entry is { child: Layout; size: number } => entry.child !== null)
      if (kept.length < 2) return kept[0]?.child ?? null
      const total = kept.reduce((sum, { size }) => sum + size, 0)
      return { direction: node.direction, children: kept.map(({ child }) => child), sizes: kept.map(({ size }) => size / total) }
    }
    const built = visit(layout)
    if (built !== null) screen.layout = built
    arrangeScreen(screen)
  }

  saved.windows.forEach(({ bounds, layout }, index) => {
    if (index === 0) return build(mainScreen.screen, mainGroup(), layout)
    if (!groupsIn(layout).some((id) => tabsOf(id).length)) return
    const first = createWindowGroup(bounds ?? { x: 100, y: 100, width: 900, height: 600 })
    if (first) build(first.screen, first, layout)
  })

  for (const [id, group] of made) {
    for (const path of tabsOf(id)) {
      const model = models.get(path)
      const found = model ? null : page(path)
      if (model) group.tabs.push(newTab(path, model))
      else if (found && !isOpen(path)) {
        pages.set(path, found)
        group.tabs.push({ path, page: found, viewState: null })
        place(found, group)
      }
    }
  }
  // Only then, as showing a file can add a page that is not there yet.
  for (const [id, group] of made) {
    const active = saved.groups[id].active
    // First the file that is behind a page.
    const file = group.tabs.find((tab) => !tab.page)
    if (file && page(active ?? '')) show(group, file.path)
    const first = group.tabs.find((tab) => tab.path === active) ?? group.tabs[0]
    if (first) show(group, first.path)
  }
  for (const id of [saved.currentFile, saved.current]) {
    const group = made.get(id)
    if (group) activate(group)
  }
}
