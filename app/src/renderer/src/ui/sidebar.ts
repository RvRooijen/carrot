import type { ProjectInfo, WorkspaceInfo } from '../../../shared/protocol'
import { fileIcon, icons } from './icons'

// Solution explorer: solution > projects > folders > files, folders first, like Rider.

interface TreeNode {
  kind: 'solution' | 'project' | 'folder' | 'file'
  name: string
  // Unique per node; for files the file path.
  id: string
  children: TreeNode[]
}

const element = document.getElementById('sidebar')!
// Everything starts collapsed except the solution itself; what you open is remembered.
const expandedKey = 'explorer.expanded'
const expanded = new Set<string>(JSON.parse(localStorage.getItem(expandedKey) ?? '[]'))
const rows = new Map<string, HTMLElement>()
const parents = new Map<string, string>()

let root: TreeNode | null = null
let open: (path: string) => void = () => {}
let activePath: string | null = null

export function renderSidebar(workspace: WorkspaceInfo, onOpen: (path: string) => void) {
  open = onOpen
  root = {
    kind: 'solution',
    name: workspace.name,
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

export function markActive(path: string) {
  activePath = path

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
  const node: TreeNode = { kind: 'project', name: project.name, id: `project:${project.directory}:${project.name}`, children: [] }
  const base = project.directory.replace(/[\\/]+$/, '')

  for (const path of project.files) {
    const inside = path.toLowerCase().startsWith(base.toLowerCase() + path.charAt(base.length))
    // Linked files from outside the project folder get their full folder path as one folder.
    const relative = inside ? path.slice(base.length + 1) : path
    const parts = relative.split(/[\\/]/)
    const fileName = parts.pop()!

    let parent = node
    let folderId = node.id
    const folderParts = inside ? parts : [parts.join('/')]
    for (const part of folderParts.filter(Boolean)) {
      folderId = `${folderId}/${part}`
      let folder = parent.children.find((c) => c.kind === 'folder' && c.name === part)
      if (!folder) {
        folder = { kind: 'folder', name: part, id: folderId, children: [] }
        parent.children.push(folder)
      }
      parent = folder
    }
    parent.children.push({ kind: 'file', name: fileName, id: path, children: [] })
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
  row.onclick = () => (node.kind === 'file' ? open(node.id) : expandable && toggle(node.id))
  rows.set(node.id, row)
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
