import { applyEdits, currentOffset, cursorScreenPosition, editor, getOrCreateModel, monaco } from './editor'
import { showActionPopup } from './actionPopup'
import { showMethodDialog } from './methodDialog'
import { showSearch } from './searchPopup'
import { initDiagnostics, refreshFile, scheduleSolutionRefresh, toggleProblems } from './diagnostics'
import type { ActionResult } from '../../shared/protocol'
import { markActive, renderSidebar } from './sidebar'
import { activeTab, closeTab, initTabs, markSaved, openPaths, showTab } from './tabs'
import { rpc } from './rpc'
import { setStatus } from './status'

let activePath: string | null = null

window.ide.getLastWorkspace().then((folder) => {
  if (folder) openWorkspace(folder)
})

document.getElementById('open-folder')!.onclick = openFolder

async function openFolder() {
  const folder = await window.ide.openFolder()
  if (folder) await openWorkspace(folder)
}

let workspaceFolder: string | null = null

async function openWorkspace(folder: string) {
  setStatus(`Loading ${folder}...`)
  try {
    const workspace = await rpc('openWorkspace', { path: folder })
    await window.ide.setLastWorkspace(folder)
    workspaceFolder = folder
    document.getElementById('workspace-name')!.textContent = workspace.name
    renderSidebar(workspace, openDocument)
    await restoreTabs(folder)
    scheduleSolutionRefresh(0)
    setStatus(
      workspace.diagnostics.length
        ? `Loaded with ${workspace.diagnostics.length} workspace warning(s), see devtools console`
        : `Loaded ${workspace.name}`
    )
    workspace.diagnostics.forEach((d) => console.warn(d))
  } catch (error) {
    setStatus(String(error))
  }
}

async function openDocument(path: string, offset?: number) {
  const model = monaco.editor.getModel(monaco.Uri.file(path)) ?? getOrCreateModel(path, await rpc('getDocumentText', { path }))
  if (editor.getModel() !== model) await flushSync()
  showTab(path, model)
  activePath = path
  markActive(path)
  saveTabs()
  refreshFile(path)

  if (offset !== undefined) {
    const position = model.getPositionAt(offset)
    editor.setPosition(position)
    editor.revealPositionInCenter(position)
  }
  editor.focus()
}

initDiagnostics((path, offset) => openDocument(path, offset))

initTabs({
  onActivate: (path) => openDocument(path),
  onClose: () => {
    activePath = activeTab()
    saveTabs()
  }
})

// Open tabs per workspace, restored when it is opened again.
function saveTabs() {
  if (workspaceFolder) localStorage.setItem(`tabs:${workspaceFolder}`, JSON.stringify({ open: openPaths(), active: activeTab() }))
}

async function restoreTabs(folder: string) {
  const saved = JSON.parse(localStorage.getItem(`tabs:${folder}`) ?? 'null') as { open: string[]; active: string | null } | null
  if (!saved) return

  for (const path of saved.open) {
    try {
      await openDocument(path)
    } catch {
      // Gone since last time.
    }
  }
  if (saved.active && openPaths().includes(saved.active)) await openDocument(saved.active)
}

// Captured on window so it also works when the editor does not have focus.
window.addEventListener(
  'keydown',
  (e) => {
    if (e.altKey && !e.ctrlKey && !e.shiftKey && e.key === '6') {
      e.preventDefault()
      e.stopPropagation()
      toggleProblems()
      return
    }
    if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 't') {
      e.preventDefault()
      e.stopPropagation()
      showSearch({
        search: (query) => rpc('search', { query }),
        onChoose: (result) => openDocument(result.path, result.kind === 'file' ? undefined : result.offset)
      })
    }
  },
  true
)

// Keep the server's in-memory solution in sync while typing. Every send goes through flushSync,
// so the diagnostics always follow the text the server has.
let syncTimer: number | undefined
let syncPending = false

editor.onDidChangeModelContent(() => {
  syncPending = true
  window.clearTimeout(syncTimer)
  syncTimer = window.setTimeout(flushSync, 200)
})

async function flushSync() {
  window.clearTimeout(syncTimer)
  const path = activePath
  const model = editor.getModel()
  if (!syncPending || !path || !model) return

  syncPending = false
  await rpc('updateDocument', { path, text: model.getValue() })
  refreshFile(path)
  scheduleSolutionRefresh()
}

let symbolTimer: number | undefined
editor.onDidChangeCursorPosition(() => {
  window.clearTimeout(symbolTimer)
  symbolTimer = window.setTimeout(showSymbolAtCursor, 150)
})

async function showSymbolAtCursor() {
  const offset = currentOffset()
  if (!activePath || offset === null) return

  await flushSync()
  const symbol = await rpc('getSymbolAt', { path: activePath, offset })
  setStatus(symbol ? `${symbol.kind}  ${symbol.display}` : '')
}

editor.addAction({
  id: 'ide.save',
  label: 'Save',
  keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
  run: async () => {
    if (!activePath) return
    await flushSync()
    await rpc('saveDocument', { path: activePath })
    markSaved(activePath)
    setStatus(`Saved ${activePath}`)
  }
})

editor.addAction({
  id: 'ide.closeTab',
  label: 'Close tab',
  keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.F4],
  run: () => {
    if (activePath) closeTab(activePath)
  }
})

editor.addAction({
  id: 'ide.actions',
  label: 'Symbol actions',
  keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.Enter],
  run: showActions
})

editor.addAction({
  id: 'ide.generate',
  label: 'Generate',
  keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.Insert],
  run: showGenerate
})

async function showActions() {
  const path = activePath
  const offset = currentOffset()
  if (!path || offset === null) return

  await flushSync()
  const symbol = await rpc('getSymbolAt', { path, offset })
  if (!symbol) {
    setStatus('No symbol at cursor')
    return
  }

  const actions = await rpc('getActions', { path, offset })
  const { x, y } = cursorScreenPosition()
  const chosen = await showActionPopup(x, y, `${symbol.kind} ${symbol.name}`, actions)
  editor.focus()
  if (!chosen) return

  await runAndApply(chosen.title, () => rpc('runAction', { actionId: chosen.id, path, offset }))
}

async function showGenerate() {
  const path = activePath
  const offset = currentOffset()
  if (!path || offset === null) return

  await flushSync()
  const menu = await rpc('getGenerateActions', { path, offset })
  if (!menu) {
    setStatus('Not inside a type')
    return
  }

  const { x, y } = cursorScreenPosition()
  const chosen = await showActionPopup(x, y, `Generate in ${menu.typeName}`, menu.actions)
  if (!chosen) {
    editor.focus()
    return
  }

  if (chosen.id === 'method') {
    const result = await showMethodDialog({
      typeName: menu.typeName,
      typeNames: await rpc('getTypeNames', { path, offset }),
      validateTypes: (types) => rpc('validateTypes', { path, offset, types }),
      preview: (spec) => rpc('previewMethod', { path, offset, ...spec }),
      cancelPreview: () => rpc('cancelPreview', {})
    })
    editor.focus()
    if (!result) return

    const { spec, body } = result
    await runAndApply(`Generate ${spec.name}`, () => rpc('generateMethod', { path, offset, ...spec, body }))
  }
}

async function runAndApply(title: string, run: () => Promise<ActionResult>) {
  const model = editor.getModel()!
  const version = model.getVersionId()

  setStatus(`${title}...`)
  const result = await run()

  // The edits are offsets into the text as it was; anything typed in the meantime would shift them.
  if (editor.getModel() !== model || model.getVersionId() !== version) {
    setStatus(`${title}: file changed while waiting, result dropped`)
    return
  }

  applyEdits(result.edits)
  setStatus(result.message ?? (result.success ? `${title} done` : `${title} failed`))
}
