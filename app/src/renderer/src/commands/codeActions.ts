import { currentPath, flushSync, forget, openDocument, openInBackground, save } from '../documents'
import { applyEdits, applyEditsTo, currentOffset, cursorScreenPosition, editor, loadedPaths, monaco } from '../editor'
import { rpc } from '../rpc'
import { showActionPopup } from '../ui/actionPopup'
import { showExtractMethodDialog } from '../ui/extractMethodDialog'
import { showChangePreview } from '../ui/changePreviewDialog'
import { askText } from '../ui/inputDialog'
import { record, type Operation } from './operations'
import { renderSidebar } from '../ui/sidebar'
import { isOpen } from '../ui/tabs'
import { showMethodDialog } from '../ui/methodDialog'
import { whileRequested } from '../ui/busy'
import { setStatus } from '../ui/status'
import type { ActionResult, ChangeProposal, SafeDeleteChoices } from '../../../shared/protocol'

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

  await proposeAndApply(`Create ${interfaceName}`, path, () =>
    rpc('proposeDependency', { path, offset, interfaceName, openPaths: loadedPaths() })
  )
}

// Ctrl+R D: Safe delete of what the cursor is on, with what still uses it in the preview.
export async function safeDelete() {
  const path = currentPath()
  const offset = currentOffset()
  if (!path || offset === null) return

  await flushSync()
  const word = editor.getModel()!.getWordAtPosition(editor.getPosition()!)?.word ?? 'symbol'
  await proposeAndApply(`Delete ${word}`, path, () => rpc('proposeSafeDelete', { path, offset }), (choices) =>
    rpc('proposeSafeDelete', { path, offset, ...choices })
  )
}

// Ctrl+R R: Rename, everywhere Roslyn finds it, and the file along when a type is named after it.
// Applied right away, as in Rider; Ctrl+Z takes it back.
export async function rename() {
  const path = currentPath()
  const offset = currentOffset()
  if (!path || offset === null) return

  await flushSync()
  const symbol = await rpc('getSymbolAt', { path, offset })
  if (!symbol) {
    setStatus('Nothing to rename here')
    return
  }
  const newName = await askText(`Rename ${symbol.name}`, symbol.name)
  editor.focus()
  if (!newName || newName === symbol.name) return

  await proposeAndApply(`Rename ${symbol.name}`, path, () => rpc('proposeRename', { path, offset, newName }), undefined, false)
}

// A change across files: worked out first, shown as a preview, and only applied on Apply. Applied, it is one
// operation, so Ctrl+Z takes it all back; and it is saved, so the disk never holds half of it.
async function proposeAndApply(
  title: string,
  path: string,
  propose: () => Promise<ChangeProposal>,
  repropose?: (choices: SafeDeleteChoices) => Promise<ChangeProposal>,
  preview = true
) {
  const offset = currentOffset()
  const first = await whileRequested(title, propose, () => rpc('cancelUserRequest', {}))
  if (!first?.success) {
    setStatus(first?.message ?? `${title}: cancelled`)
    return
  }
  const proposal = preview
    ? await showChangePreview(title, first, { onNavigate: (place) => openDocument(place.path, place.offset), repropose })
    : first
  editor.focus()
  if (!proposal) {
    rpc('discardProposal', {})
    setStatus(`${title}: cancelled`)
    return
  }

  lastOperation = null
  const result = await runAndApply(title, () => rpc('applyProposal', { proposalId: proposal.proposalId, openPaths: loadedPaths() }))
  if (!result?.success) return
  const operation = lastOperation as Operation | null

  for (const file of result.openFileEdits) {
    const model = monaco.editor.getModel(monaco.Uri.file(file.path))
    if (!model) continue
    const before = model.getValue()
    applyEditsTo(model, file.edits)
    operation?.others.push({ path: file.path, before, after: model.getValue(), open: true })
  }
  for (const file of result.writtenFiles ?? []) operation?.others.push({ ...file, open: false })
  for (const file of result.deletedFiles ?? []) {
    forget(file.path)
    operation?.deleted.push(file)
  }
  if (result.workspace) renderSidebar(result.workspace)

  if (isOpen(path)) await save(path)
  for (const file of result.openFileEdits) await save(file.path)
  for (const created of result.createdFiles) {
    await openInBackground(created)
    operation?.created.push({ path: created, text: await rpc('getDocumentText', { path: created }) })
  }

  // The file you were in got another name (a renamed type): continue in the new one, at the same spot.
  const moved = result.deletedFiles?.some((f) => f.path === path) && result.createdFiles.length === 1
  if (moved) await openDocument(result.createdFiles[0], offset ?? undefined)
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

  const alternativeBefore = model.getAlternativeVersionId()
  applyEdits(result.edits)
  if (result.edits.length) lastOperation = record(title, model, alternativeBefore)
  setStatus(result.message ?? (result.success ? `${title} done` : `${title} failed`))
  return result
}

// The operation runAndApply recorded last, for a caller that changes more files to add those to it.
let lastOperation: Operation | null = null
