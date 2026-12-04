import { editor, monaco } from '../editor'
import { fileIcon, icons } from './icons'

interface Tab {
  path: string
  viewState: monaco.editor.ICodeEditorViewState | null
  // Alternative version id at load or last save; different means unsaved changes.
  savedVersion: number
}

export interface TabEvents {
  onActivate: (path: string) => void
  onClose: (path: string) => void
}

const element = document.getElementById('tabs')!
const tabs: Tab[] = []
let active: string | null = null
let events: TabEvents = { onActivate: () => {}, onClose: () => {} }

export function initTabs(handlers: TabEvents) {
  events = handlers
  editor.onDidChangeModelContent(render)
}

export function openPaths() {
  return tabs.map((t) => t.path)
}

export function activeTab() {
  return active
}

// Shows the model of the path in the editor, adding a tab for it when there is none.
export function showTab(path: string, model: monaco.editor.ITextModel) {
  if (active === path && editor.getModel() === model) return

  const current = tabs.find((t) => t.path === active)
  if (current) current.viewState = editor.saveViewState()

  let tab = tabs.find((t) => t.path === path)
  if (!tab) {
    tab = { path, viewState: null, savedVersion: model.getAlternativeVersionId() }
    tabs.push(tab)
  }

  editor.setModel(model)
  if (tab.viewState) editor.restoreViewState(tab.viewState)
  active = path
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

  tabs.splice(index, 1)
  // The model is kept, so unsaved changes are still there when the file is opened again.
  if (active === path) {
    active = null
    const next = tabs[index] ?? tabs[index - 1]
    if (next) events.onActivate(next.path)
    else editor.setModel(null)
  }
  events.onClose(path)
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
  render()
}

function render() {
  element.replaceChildren(
    ...tabs.map((tab) => {
      const name = tab.path.split(/[\\/]/).pop()!
      const model = monaco.editor.getModel(monaco.Uri.file(tab.path))
      const dirty = model !== null && model.getAlternativeVersionId() !== tab.savedVersion

      const item = document.createElement('div')
      item.className = `tab${tab.path === active ? ' active' : ''}${dirty ? ' dirty' : ''}`
      item.title = tab.path
      item.innerHTML = `<span class="icon">${fileIcon(name)}</span><span class="label"></span><span class="close">${icons.close}</span>`
      item.querySelector('.label')!.textContent = dirty ? `${name} •` : name

      item.onmousedown = (e) => {
        if (e.button === 1) {
          e.preventDefault()
          closeTab(tab.path)
        }
      }
      item.onclick = (e) => {
        if ((e.target as HTMLElement).closest('.close')) closeTab(tab.path)
        else events.onActivate(tab.path)
      }
      return item
    })
  )
  element.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
