import type { ProjectInfo, WorkspaceInfo } from '../../../shared/protocol'
import { fileIcon, icons } from './icons'

// Solution explorer: solution > projects > folders > files, folders first, like Rider.

export interface ExplorerNode {
  kind: 'solution' | 'project' | 'folder' | 'file'
  name: string
  // On disk: the solution or project file, the folder, or the file.
  path: string
}

interface TreeNode extends ExplorerNode {
  // Unique per node; for files the file path.
  id: string
  children: TreeNode[]
}

export interface SidebarEvents {
  // preview: a single click, which opens it in the preview tab; a double click keeps it.
  onOpen: (path: string, preview: boolean) => void
  onContextMenu: (node: ExplorerNode, x: number, y: number) => void
}

const element = document.getElementById('sidebar')!
// Everything starts collapsed except the solution itself; what you open is remembered.
const expandedKey = 'explorer.expanded'
const expanded = new Set<string>(JSON.parse(localStorage.getItem(expandedKey) ?? '[]'))
const rows = new Map<string, HTMLElement>()
const parents = new Map<string, string>()

let root: TreeNode | null = null
let events: SidebarEvents = { onOpen: () => {}, onContextMenu: () => {} }
let activePath: string | null = null

export function initSidebar(handlers: SidebarEvents) {
  events = handlers
}

export function renderSidebar(workspace: WorkspaceInfo) {
  root = {
    kind: 'solution',
    name: workspace.name,
    path: workspace.path,
    id: `solution:${workspace.name}`,
    children: workspace.projects.map(buildProject)
  }

  parents.clear()
  const walk = (node: TreeNode) =>
    node.children.forEach((child) => {
      parents.set(child.id, node.id)
      walk(child)
    })
  walk(root)

  expanded.add(root.id)
  render()
}

// How git sees each file that is changed, by its path in lower case; the name gets the color of it.
let changes = new Map<string, string>()

export function markChanges(byPath: Map<string, string>) {
  changes = byPath
  for (const [id, row] of rows) setChange(row, id)
}

function setChange(row: HTMLElement, path: string) {
  const kind = changes.get(path.toLowerCase())
  if (kind) row.dataset.git = kind
  else delete row.dataset.git
}

export function markActive(path: string | null) {
  activePath = path
  if (path === null) {
    for (const row of rows.values()) row.classList.remove('active')
    return
  }

  // Open the folders above it, so a file opened from search shows up in the tree.
  let changed = false
  for (let id = parents.get(path); id; id = parents.get(id)) {
    if (!expanded.has(id)) {
      expanded.add(id)
      changed = true
    }
  }
  if (changed) {
    saveExpanded()
    render()
  }

  for (const [id, row] of rows) row.classList.toggle('active', id === path)
  rows.get(path)?.scrollIntoView({ block: 'nearest' })
}

function buildProject(project: ProjectInfo): TreeNode {
  const node: TreeNode = { kind: 'project', name: project.name, path: project.filePath, id: `project:${project.directory}:${project.name}`, children: [] }
  const base = project.directory.replace(/[\\/]+$/, '')

  for (const path of project.files) {
    const inside = path.toLowerCase().startsWith(base.toLowerCase() + path.charAt(base.length))
    // Linked files from outside the project folder get their full folder path as one folder.
    const relative = inside ? path.slice(base.length + 1) : path
    const parts = relative.split(/[\\/]/)
    const fileName = parts.pop()!

    let parent = node
    let folderId = node.id
    let folderPath = inside ? base : ''
    const separator = path.includes('\\') ? '\\' : '/'
    const folderParts = inside ? parts : [parts.join(separator)]
    for (const part of folderParts.filter(Boolean)) {
      folderId = `${folderId}/${part}`
      folderPath = folderPath ? `${folderPath}${separator}${part}` : part
      let folder = parent.children.find((c) => c.kind === 'folder' && c.name === part)
      if (!folder) {
        folder = { kind: 'folder', name: part, path: folderPath, id: folderId, children: [] }
        parent.children.push(folder)
      }
      parent = folder
    }
    parent.children.push({ kind: 'file', name: fileName, path, id: path, children: [] })
  }

  sort(node)
  return node
}

function sort(node: TreeNode) {
  node.children.sort((a, b) => {
    if ((a.kind === 'file') !== (b.kind === 'file')) return a.kind === 'file' ? 1 : -1
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  })
  node.children.forEach(sort)
}

function render() {
  rows.clear()
  if (!root) return

  const scroll = element.scrollTop
  const fragment = document.createDocumentFragment()
  renderNode(root, 0, fragment)
  element.replaceChildren(fragment)
  element.scrollTop = scroll
}

function renderNode(node: TreeNode, depth: number, into: DocumentFragment) {
  const row = document.createElement('div')
  row.className = `tree-row ${node.kind}${node.id === activePath ? ' active' : ''}`
  row.style.paddingLeft = `${6 + depth * 16}px`
  row.title = node.kind === 'file' ? node.id : node.name

  const expandable = node.children.length > 0
  const isOpen = expandable && expanded.has(node.id)

  const chevron = document.createElement('span')
  chevron.className = 'chevron'
  if (expandable) chevron.innerHTML = isOpen ? icons.chevronDown : icons.chevronRight

  const icon = document.createElement('span')
  icon.className = 'icon'
  icon.innerHTML = iconFor(node, isOpen)

  const label = document.createElement('span')
  label.className = 'label'
  label.textContent = node.name

  row.append(chevron, icon, label)
  row.onclick = () => (node.kind === 'file' ? events.onOpen(node.path, true) : expandable && toggle(node.id))
  if (node.kind === 'file') row.ondblclick = () => events.onOpen(node.path, false)
  row.oncontextmenu = (e) => {
    e.preventDefault()
    events.onContextMenu({ kind: node.kind, name: node.name, path: node.path }, e.clientX, e.clientY)
  }
  rows.set(node.id, row)
  if (node.kind === 'file') setChange(row, node.path)
  into.append(row)

  if (!isOpen) return
  for (const child of node.children) renderNode(child, depth + 1, into)
}

function toggle(id: string) {
  if (!expanded.delete(id)) expanded.add(id)
  saveExpanded()
  render()
}

function saveExpanded() {
  localStorage.setItem(expandedKey, JSON.stringify([...expanded]))
}

function iconFor(node: TreeNode, isOpen: boolean) {
  switch (node.kind) {
    case 'solution':
      return icons.solution
    case 'project':
      return icons.project
    case 'folder':
      return isOpen ? icons.folderOpen : icons.folder
    case 'file':
      return fileIcon(node.name)
  }
}
