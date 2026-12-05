import { openDocument } from '../documents'
import { editor } from '../editor'
import { rpc } from '../rpc'
import { setStatus } from '../ui/status'
import type { ViewInfo, ViewManifest, WorkspaceInfo } from '../../../shared/protocol'
import { initRouter, keptEvents, methodsOfRun, onEvents, onRunState, type RunState, type ViewEvent } from './router'
import { ViewFrame, type Zoom } from './viewFrame'

// The run as one big canvas: the projects of the solution as blocks, laid out by their references, with lines
// between them that light up when a call goes from one into the other. A project block counts what its process
// does (calls, logs, exceptions, HTTP); the classes that have a view show that view inside it. Zoomed out a view
// is in "overview" (a glance), zoomed in "detail". Where blocks are and how it is zoomed is personal: kept in
// this machine's storage, not in the repo.

const ClassWidth = 560
const ClassHeight = 380
const ClassHeader = 26
const Gap = 12
const ProjectHeader = 56
const ColumnGap = 140
const RowGap = 48
// Below this scale a view shows its overview.
const DetailScale = 0.55

interface Camera {
  x: number
  y: number
  scale: number
}

interface Saved {
  positions: Record<string, { x: number; y: number }>
  camera: Camera | null
}

interface ProjectBlock {
  name: string
  element: HTMLElement
  stats: HTMLElement
  x: number
  y: number
  width: number
  height: number
  counts: { calls: number; logs: number; warnings: number; exceptions: number; http: number }
  pulse: number | null
}

interface ClassBlock {
  view: ViewInfo
  frame: ViewFrame
  element: HTMLElement
  holder: HTMLElement
  note: HTMLElement
  errors: HTMLElement
  project: ProjectBlock
  // Position within the world.
  x: number
  y: number
  zoom: Zoom
  manifest: ViewManifest | null
}

const root = document.createElement('div')
root.id = 'canvas'
root.innerHTML = `
  <div class="canvas-bar">
    <span class="canvas-run"></span>
    <span class="canvas-note"></span>
    <span class="toolbar-spacer"></span>
    <button class="canvas-fit" title="Show everything">Fit</button>
    <span class="canvas-hint">Alt+Enter on a class: Create view · Alt+5: back to the code</span>
  </div>
  <div class="canvas-viewport">
    <div class="canvas-world">
      <svg class="canvas-edges"></svg>
    </div>
  </div>`
const runLabel = root.querySelector<HTMLElement>('.canvas-run')!
const noteLabel = root.querySelector<HTMLElement>('.canvas-note')!
const viewport = root.querySelector<HTMLElement>('.canvas-viewport')!
const world = root.querySelector<HTMLElement>('.canvas-world')!
const edges = root.querySelector<SVGSVGElement>('.canvas-edges')!

let workspace: WorkspaceInfo | null = null
let views: ViewInfo[] = []
let projects = new Map<string, ProjectBlock>()
let classes = new Map<string, ClassBlock>()
let camera: Camera = { x: 40, y: 40, scale: 0.5 }
let saved: Saved = { positions: {}, camera: null }
let visible = false
let stale = true

export function initCanvas() {
  // In the place of the tabs and the editor, above the bottom panel.
  document.getElementById('panel-splitter')!.before(root)
  initRouter()
  onEvents(deliver)
  onRunState(showRun)
  root.querySelector<HTMLButtonElement>('.canvas-fit')!.onclick = () => fit()
  initPanZoom()
}

export function setCanvasWorkspace(info: WorkspaceInfo) {
  workspace = info
  saved = JSON.parse(localStorage.getItem(storageKey()) ?? 'null') ?? { positions: {}, camera: null }
  camera = saved.camera ?? camera
  stale = true
  if (visible) void refresh()
}

// Something changed views on disk (made, updated, renamed along with code): read them again when shown.
export function viewsChanged() {
  stale = true
  if (visible) void refresh()
}

export function isCanvasVisible() {
  return visible
}

export async function toggleCanvas() {
  if (visible) hideCanvas()
  else await showCanvas()
}

export async function showCanvas(focusType?: string) {
  visible = true
  document.getElementById('editor-area')!.classList.add('canvas-open')
  if (stale) await refresh()
  if (focusType && classes.has(focusType)) focus(classes.get(focusType)!)
  else applyCamera()
}

export function hideCanvas() {
  visible = false
  document.getElementById('editor-area')!.classList.remove('canvas-open')
  editor.layout()
  editor.focus()
}

async function refresh() {
  stale = false
  if (!workspace) return
  views = await rpc('getViews', {}).catch(() => [])
  build()
  if (!saved.camera) fit()
  else applyCamera()
}

function storageKey() {
  return `canvas:${workspace?.path ?? ''}`
}

function save() {
  saved.camera = camera
  localStorage.setItem(storageKey(), JSON.stringify(saved))
}

// --- Layout ---------------------------------------------------------------------------------------------------

function build() {
  for (const block of classes.values()) block.frame.dispose()
  for (const block of projects.values()) block.element.remove()
  projects = new Map()
  classes = new Map()

  const names = workspace!.projects.map((p) => p.name)
  const references = new Map(workspace!.projects.map((p) => [p.name, p.references.filter((r) => names.includes(r))]))
  const viewsOf = new Map<string, ViewInfo[]>()
  for (const view of views) {
    const owner = view.project && names.includes(view.project) ? view.project : '(not in the solution)'
    viewsOf.set(owner, [...(viewsOf.get(owner) ?? []), view])
  }
  if (viewsOf.has('(not in the solution)')) names.push('(not in the solution)')

  // Columns by depth: what nothing references (the programs you start) on the left, what they use to the right.
  const depth = new Map<string, number>()
  const depthOf = (name: string, seen = new Set<string>()): number => {
    if (depth.has(name)) return depth.get(name)!
    if (seen.has(name)) return 0
    seen.add(name)
    const referrers = names.filter((n) => references.get(n)?.includes(name))
    const d = referrers.length ? Math.max(...referrers.map((r) => depthOf(r, seen) + 1)) : 0
    depth.set(name, d)
    return d
  }
  const columns: string[][] = []
  for (const name of names) (columns[depthOf(name)] ??= []).push(name)

  let x = 0
  for (const column of columns) {
    if (!column) continue
    let y = 0
    let widest = 0
    for (const name of column.sort()) {
      const block = projectBlock(name, viewsOf.get(name) ?? [])
      const position = saved.positions[name] ?? { x, y }
      place(block, position.x, position.y)
      y += block.height + RowGap
      widest = Math.max(widest, block.width)
    }
    x += widest + ColumnGap
  }
  drawEdges(references)
}

function projectBlock(name: string, projectViews: ViewInfo[]): ProjectBlock {
  const element = document.createElement('div')
  element.className = 'project-block'
  const header = document.createElement('div')
  header.className = 'project-header'
  header.textContent = name
  const stats = document.createElement('div')
  stats.className = 'project-stats'
  element.append(header, stats)

  const columns = Math.min(2, Math.max(1, projectViews.length))
  const rows = Math.ceil(projectViews.length / columns)
  const width = projectViews.length ? columns * ClassWidth + (columns - 1) * Gap + 2 * Gap : 280
  const height = ProjectHeader + (projectViews.length ? rows * (ClassHeight + ClassHeader + Gap) + Gap : 12)
  element.style.width = `${width}px`
  element.style.height = `${height}px`

  const block: ProjectBlock = { name, element, stats, x: 0, y: 0, width, height, counts: { calls: 0, logs: 0, warnings: 0, exceptions: 0, http: 0 }, pulse: null }
  projects.set(name, block)
  world.append(element)
  renderStats(block)
  draggable(header, block)
  header.ondblclick = () => focusArea(block.x, block.y, block.width, block.height)

  projectViews.forEach((view, i) => {
    const cx = Gap + (i % columns) * (ClassWidth + Gap)
    const cy = ProjectHeader + Math.floor(i / columns) * (ClassHeight + ClassHeader + Gap)
    classes.set(view.type, classBlock(view, block, cx, cy))
  })
  return block
}

function classBlock(view: ViewInfo, project: ProjectBlock, x: number, y: number): ClassBlock {
  const element = document.createElement('div')
  element.className = 'class-block'
  element.style.left = `${x}px`
  element.style.top = `${y}px`
  element.style.width = `${ClassWidth}px`

  const header = document.createElement('div')
  header.className = 'class-header'
  const title = document.createElement('span')
  title.className = 'class-name'
  title.textContent = view.name
  title.title = view.type
  const errors = document.createElement('span')
  errors.className = 'class-errors'
  const note = document.createElement('span')
  note.className = 'class-note'
  const actions = document.createElement('span')
  actions.className = 'class-actions'
  header.append(title, errors, note, actions)

  const holder = document.createElement('div')
  holder.className = 'class-view'
  holder.style.width = `${ClassWidth}px`
  holder.style.height = `${ClassHeight}px`
  element.append(header, holder)
  project.element.append(element)

  const block: ClassBlock = {
    view,
    element,
    holder,
    note,
    errors,
    project,
    x,
    y,
    zoom: zoomFor(camera.scale),
    manifest: null,
    frame: new ViewFrame(view, {
      onReady: (manifest) => recorded(block, manifest),
      onReveal: (target) => reveal(target.type, target.member, target.find),
      onError: (message) => {
        errors.textContent = '●'
        errors.title = message
      }
    })
  }

  const button = (label: string, tooltip: string, run: () => void) => {
    const b = document.createElement('button')
    b.textContent = label
    b.title = tooltip
    b.onclick = (e) => {
      e.stopPropagation()
      run()
    }
    actions.append(b)
    return b
  }
  if (view.missing.length) button('Update view', 'The class changed since this view was made: let Claude update it', () => updateView(block))
  button('Code', `Go to ${view.type}`, () => reveal(view.type, null, null))
  button('Reload', 'Load the view again', () => load(block))
  button('✕', 'Delete this view', () => deleteView(block))
  header.ondblclick = () => focus(block)
  holder.onclick = () => {
    if (block.zoom === 'overview') focus(block)
  }

  holder.append(block.frame.element)
  showNote(block)
  load(block)
  return block
}

function load(block: ClassBlock) {
  block.errors.textContent = ''
  const { width, height } = frameSize(block.zoom)
  block.holder.classList.toggle('overview', block.zoom === 'overview')
  block.frame.load(width, height, block.zoom)
}

// Zoomed out, a view gets half the room shown twice as big, so its overview stays readable.
function frameSize(zoom: Zoom) {
  return zoom === 'overview' ? { width: ClassWidth / 2, height: ClassHeight / 2 } : { width: ClassWidth, height: ClassHeight }
}

const zoomFor = (scale: number): Zoom => (scale < DetailScale ? 'overview' : 'detail')

function place(block: ProjectBlock, x: number, y: number) {
  block.x = x
  block.y = y
  block.element.style.left = `${x}px`
  block.element.style.top = `${y}px`
}

function drawEdges(references: Map<string, string[]>) {
  edges.innerHTML = ''
  for (const [from, targets] of references) {
    for (const to of targets) {
      const a = projects.get(from)
      const b = projects.get(to)
      if (!a || !b) continue
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      path.dataset.from = from
      path.dataset.to = to
      path.setAttribute('d', edgePath(a, b))
      edges.append(path)
    }
  }
}

function edgePath(a: ProjectBlock, b: ProjectBlock) {
  const forward = b.x >= a.x + a.width
  const x1 = forward ? a.x + a.width : a.x
  const y1 = a.y + 28
  const x2 = forward ? b.x : b.x + b.width
  const y2 = b.y + 28
  const bend = Math.max(60, Math.abs(x2 - x1) / 2) * (forward ? 1 : -1)
  return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`
}

function redrawEdges() {
  for (const path of edges.querySelectorAll('path')) {
    const a = projects.get(path.dataset.from!)
    const b = projects.get(path.dataset.to!)
    if (a && b) path.setAttribute('d', edgePath(a, b))
  }
}

// --- Camera ---------------------------------------------------------------------------------------------------

function applyCamera() {
  world.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})`
  const zoom = zoomFor(camera.scale)
  for (const block of classes.values()) {
    if (block.zoom === zoom) continue
    block.zoom = zoom
    block.holder.classList.toggle('overview', zoom === 'overview')
    const { width, height } = frameSize(zoom)
    block.frame.resize(width, height, zoom)
  }
}

function fit() {
  const blocks = [...projects.values()]
  if (!blocks.length) return
  const left = Math.min(...blocks.map((b) => b.x))
  const top = Math.min(...blocks.map((b) => b.y))
  const right = Math.max(...blocks.map((b) => b.x + b.width))
  const bottom = Math.max(...blocks.map((b) => b.y + b.height))
  focusArea(left, top, right - left, bottom - top)
}

function focus(block: ClassBlock) {
  focusArea(block.project.x + block.x, block.project.y + block.y, ClassWidth, ClassHeight + ClassHeader)
}

function focusArea(x: number, y: number, width: number, height: number) {
  const box = viewport.getBoundingClientRect()
  const margin = 40
  const scale = Math.min(1.25, Math.max(0.08, Math.min((box.width - 2 * margin) / width, (box.height - 2 * margin) / height)))
  camera = {
    scale,
    x: (box.width - width * scale) / 2 - x * scale,
    y: (box.height - height * scale) / 2 - y * scale
  }
  applyCamera()
  save()
}

function initPanZoom() {
  viewport.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      const box = viewport.getBoundingClientRect()
      const px = e.clientX - box.left
      const py = e.clientY - box.top
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015))
      const scale = Math.min(2, Math.max(0.05, camera.scale * factor))
      camera = { scale, x: px - ((px - camera.x) * scale) / camera.scale, y: py - ((py - camera.y) * scale) / camera.scale }
      applyCamera()
      saveSoon()
    },
    { passive: false }
  )

  viewport.addEventListener('pointerdown', (e) => {
    const target = e.target as Element
    if (target !== viewport && target !== world && !target.closest('.canvas-edges')) return
    const start = { x: e.clientX, y: e.clientY, cx: camera.x, cy: camera.y }
    viewport.setPointerCapture(e.pointerId)
    viewport.classList.add('panning')
    const move = (m: PointerEvent) => {
      camera = { ...camera, x: start.cx + m.clientX - start.x, y: start.cy + m.clientY - start.y }
      applyCamera()
    }
    const up = () => {
      viewport.removeEventListener('pointermove', move)
      viewport.removeEventListener('pointerup', up)
      viewport.classList.remove('panning')
      save()
    }
    viewport.addEventListener('pointermove', move)
    viewport.addEventListener('pointerup', up)
  })
}

let saveTimer: number | null = null
function saveSoon() {
  if (saveTimer !== null) clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => {
    saveTimer = null
    save()
  }, 300)
}

// A project block moves by its header; where you put it is kept.
function draggable(handle: HTMLElement, block: ProjectBlock) {
  handle.addEventListener('pointerdown', (e) => {
    e.stopPropagation()
    const start = { x: e.clientX, y: e.clientY, bx: block.x, by: block.y }
    handle.setPointerCapture(e.pointerId)
    const move = (m: PointerEvent) => {
      place(block, start.bx + (m.clientX - start.x) / camera.scale, start.by + (m.clientY - start.y) / camera.scale)
      redrawEdges()
    }
    const up = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      saved.positions[block.name] = { x: block.x, y: block.y }
      save()
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
  })
}

// --- Live ---------------------------------------------------------------------------------------------------

function deliver(events: ViewEvent[]) {
  for (const block of classes.values()) block.frame.deliver(events)

  for (const event of events) {
    if (event.kind === 'run' && event.data.phase === 'start') {
      for (const project of projects.values()) project.counts = { calls: 0, logs: 0, warnings: 0, exceptions: 0, http: 0 }
      for (const block of classes.values()) showNote(block)
    }
    const project = event.project ? projects.get(event.project) : undefined
    if (!project) continue
    const counts = project.counts
    if (event.kind === 'trace' && event.data.phase === 'enter') counts.calls++
    if (event.kind === 'logs') {
      counts.logs++
      if (['Warning', 'Error', 'Critical'].includes(String(event.data.level))) counts.warnings++
    }
    if (event.kind === 'exceptions') counts.exceptions++
    if (event.kind === 'http' && event.data.phase === 'request') counts.http++
    if (event.kind !== 'output') pulse(project)

    // A call from code of one project into another lights the line between them.
    const into = event.method?.project
    const from = event.scopes[0]?.project
    if (into && from && into !== from) flash(from, into)
  }
  if (!statsFrame) statsFrame = requestAnimationFrame(renderAllStats)
}

let statsFrame: number | null = null
function renderAllStats() {
  statsFrame = null
  for (const block of projects.values()) renderStats(block)
}

function renderStats(block: ProjectBlock) {
  const c = block.counts
  block.stats.innerHTML = [
    `<span>${c.calls} calls</span>`,
    `<span>${c.logs} logs</span>`,
    c.warnings ? `<span class="warn">${c.warnings} warnings</span>` : '',
    c.exceptions ? `<span class="error">${c.exceptions} exceptions</span>` : '',
    `<span>${c.http} http</span>`
  ].join('')
}

function pulse(block: ProjectBlock) {
  block.element.classList.add('active')
  if (block.pulse !== null) clearTimeout(block.pulse)
  block.pulse = window.setTimeout(() => {
    block.pulse = null
    block.element.classList.remove('active')
  }, 600)
}

function flash(from: string, to: string) {
  for (const path of edges.querySelectorAll<SVGPathElement>('path')) {
    if ((path.dataset.from === from && path.dataset.to === to) || (path.dataset.from === to && path.dataset.to === from)) {
      path.classList.remove('hot')
      void path.getBoundingClientRect()
      path.classList.add('hot')
    }
  }
}

function showRun(state: RunState) {
  if (state.state === 'none') runLabel.textContent = 'No run yet: Shift+F10 runs, the views fill as it goes'
  else if (state.state === 'running') runLabel.textContent = `▶ ${state.profile} running`
  else runLabel.textContent = `■ ${state.profile} ${state.exitCode === 0 ? 'finished' : state.exitCode === null ? 'stopped' : `exited with ${state.exitCode}`}`
  runLabel.className = `canvas-run ${state.state}`
  for (const block of classes.values()) showNote(block)
}

// --- Views ----------------------------------------------------------------------------------------------------

// A view loaded: what it asked for is saved, and it gets what already happened in this run.
async function recorded(block: ClassBlock, manifest: ViewManifest) {
  block.manifest = manifest
  block.frame.deliver(keptEvents())
  try {
    const info = await rpc('saveViewManifest', manifest)
    block.view = { ...block.view, missing: info.missing, recorded: true }
  } catch (error) {
    noteLabel.textContent = `${block.view.name}: ${String(error)}`
  }
  showNote(block)
}

// Methods the view traces that this run does not: they are rewritten from the next run on.
function showNote(block: ClassBlock) {
  const notes: string[] = []
  if (block.view.missing.length) notes.push(`outdated: ${block.view.missing.length} gone from the code`)
  const run = methodsOfRun()
  if (block.manifest && run.length) {
    const untraced = block.manifest.traces.filter(
      (t) => !run.some((m) => m.emit && m.member === t.member && m.type.replace(/\+/g, '.') === t.type.replace(/\+/g, '.'))
    )
    if (untraced.length) notes.push(`run again to trace ${untraced.length} method${untraced.length === 1 ? '' : 's'}`)
  }
  block.note.textContent = notes.join(' · ')
  block.note.title = block.view.missing.join('\n')
}

async function reveal(type: string, member: string | null | undefined, find: string | null | undefined) {
  const place = await rpc('reveal', { type, member: member ?? null, find: find ?? null })
  if (!place.path) {
    setStatus(`${type}${member ? `.${member}` : ''} is not in the code`)
    return
  }
  hideCanvas()
  await openDocument(place.path, place.offset)
}

async function updateView(block: ClassBlock) {
  setStatus(`Updating the view of ${block.view.name}...`)
  const result = await rpc('updateView', { type: block.view.type })
  setStatus(result.success ? `View of ${block.view.name} updated` : (result.message ?? 'Update failed'))
  if (result.success) {
    stale = true
    await refresh()
  }
}

async function deleteView(block: ClassBlock) {
  if (!confirm(`Delete the view of ${block.view.name}?`)) return
  await rpc('deleteView', { type: block.view.type })
  stale = true
  await refresh()
}
