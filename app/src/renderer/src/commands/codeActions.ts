import { currentPath, flushSync, openInBackground } from '../documents'
import { applyEdits, applyEditsTo, currentOffset, cursorScreenPosition, editor, monaco } from '../editor'
import { rpc } from '../rpc'
import { showActionPopup } from '../ui/actionPopup'
import { showExtractMethodDialog } from '../ui/extractMethodDialog'
import { askText } from '../ui/inputDialog'
import { renderSidebar } from '../ui/sidebar'
import { openPaths } from '../ui/tabs'
import { showMethodDialog } from '../ui/methodDialog'
import { whileRequested } from '../ui/busy'
import { setStatus } from '../ui/status'
import type { ActionResult } from '../../../shared/protocol'

// Alt+Enter: actions for the selection when there is one, otherwise for the symbol under the cursor.
export async function showSymbolActions() {
  const path = currentPath()
  const offset = currentOffset()
  if (!path || offset === null) return

  await flushSync()
  const selection = editor.getSelection()
  if (selection && !selection.isEmpty()) return showSelectionActions(path, selection)

  const symbol = await rpc('getSymbolAt', { path, offset })
  const actions = await rpc('getActions', { path, offset })
  if (!symbol && actions.length === 0) {
    setStatus('No symbol at cursor')
    return
  }

  const word = editor.getModel()!.getWordAtPosition(editor.getPosition()!)?.word ?? ''
  const { x, y } = cursorScreenPosition()
  const chosen = await showActionPopup(x, y, symbol ? `${symbol.kind} ${symbol.name}` : word, actions)
  editor.focus()
  if (!chosen) return

  if (chosen.id === 'create-dependency') return createDependency(path, offset, chosen.title)
  await runAndApply(chosen.title, () => rpc('runAction', { actionId: chosen.id, path, offset }))
}

// A name used before it exists becomes an injected interface with a class behind it, written by Claude.
async function createDependency(path: string, offset: number, title: string) {
  const suggested = /Create dependency (\S+?)(?:\.\.\.)?$/.exec(title)?.[1] ?? ''
  const interfaceName = await askText('Interface name', suggested)
  editor.focus()
  if (!interfaceName) return

  const result = await runAndApply(`Create ${interfaceName}`, () =>
    rpc('createDependency', { path, offset, interfaceName, openPaths: openPaths() })
  )
  if (!result?.success) return

  for (const file of result.openFileEdits) {
    const model = monaco.editor.getModel(monaco.Uri.file(file.path))
    if (model) applyEditsTo(model, file.edits)
  }
  if (result.workspace) renderSidebar(result.workspace)
  for (const created of result.createdFiles) await openInBackground(created)
}

async function showSelectionActions(path: string, selection: monaco.Selection) {
  const model = editor.getModel()!
  const start = model.getOffsetAt(selection.getStartPosition())
  const length = model.getOffsetAt(selection.getEndPosition()) - start

  const analysis = await rpc('analyzeExtractMethod', { path, start, length })
  if (!analysis.success) {
    setStatus(analysis.message ?? 'Nothing to do with this selection')
    return
  }

  const { x, y } = cursorScreenPosition()
  const chosen = await showActionPopup(x, y, 'Selection', [{ id: 'extract-method', title: 'Extract method...' }])
  if (!chosen) {
    editor.focus()
    return
  }

  const options = await showExtractMethodDialog({
    analysis,
    preview: (options) => rpc('extractMethod', { path, start, length, apply: false, ...options })
  })
  editor.focus()
  if (!options) return

  await runAndApply(`Extract ${options.name}`, () => rpc('extractMethod', { path, start, length, apply: true, ...options }))
}

// Alt+Insert: add something to the type the cursor is in.
export async function showGenerate() {
  const path = currentPath()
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

// Applies the result's edits to the file in the editor; hands the result back when they went in.
// Meanwhile the busy card shows at the cursor, and Esc cancels.
async function runAndApply<T extends ActionResult>(title: string, run: () => Promise<T>): Promise<T | null> {
  const model = editor.getModel()!
  const version = model.getVersionId()

  const result = await whileRequested(title, run, () => rpc('cancelUserRequest', {}))
  if (!result) {
    setStatus(`${title}: cancelled`)
    return null
  }

  // The edits are offsets into the text as it was; anything typed in the meantime would shift them.
  if (editor.getModel() !== model || model.getVersionId() !== version) {
    setStatus(`${title}: file changed while waiting, result dropped`)
    return null
  }

  applyEdits(result.edits)
  setStatus(result.message ?? (result.success ? `${title} done` : `${title} failed`))
  return result
}
