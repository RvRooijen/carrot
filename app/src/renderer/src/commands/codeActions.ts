import { currentPath, flushSync, forget, openDocument, openInBackground, save } from '../documents'
import { applyEdits, applyEditsTo, currentOffset, cursorScreenPosition, editor, loadedPaths, monaco } from '../editor'
import { rpc } from '../rpc'
import { showActionPopup } from '../ui/actionPopup'
import { showChangePreview } from '../ui/changePreviewDialog'
import { askText } from '../ui/inputDialog'
import { startLinkedRename } from './linkedRename'
import { withThoughtLine } from './thoughtLine'
import { record, type Operation } from './operations'
import { renderSidebar } from '../ui/sidebar'
import { isOpen } from '../ui/tabs'
import { showMethodDialog } from '../ui/methodDialog'
import { whileRequested } from '../ui/busy'
import { setStatus } from '../ui/status'
import type { ActionInfo, ActionResult, ChangeProposal, MultiFileResult, SafeDeleteChoices } from '../../../shared/protocol'

// Alt+Enter: actions for the selection when there is one, otherwise for the symbol under the cursor.
export async function showSymbolActions() {
  const path = currentPath()
  const offset = currentOffset()
  if (!path || offset === null) return

  await flushSync()
  const selection = editor.getSelection()
  if (selection && !selection.isEmpty()) return showSelectionActions(path, selection)

  const [symbol, actions] = await Promise.all([rpc('getSymbolAt', { path, offset }), rpc('getActions', { path, offset })])
  if (!symbol && actions.length === 0) {
    setStatus('No symbol at cursor')
    return
  }

  const word = editor.getModel()!.getWordAtPosition(editor.getPosition()!)?.word ?? ''
  const { x, y } = cursorScreenPosition()
  const chosen = await showActionPopup(x, y, symbol ? `${symbol.kind} ${symbol.name}` : word, actions, previewOf)
  editor.focus()
  if (!chosen) return

  if (isRoslyn(chosen)) return applyRoslyn(chosen, path)
  if (chosen.id === 'create-dependency') return createDependency(path, offset, chosen.title)
  if (chosen.id === 'move-to-file') return moveToFile(chosen.title, path, offset)
  if (chosen.id === 'move-code-behind') return moveCodeBehind(chosen.title, path, offset)
  if (chosen.id === 'propose-integration') {
    // In the background: the thought line shows what Claude does, the preview comes when it is done.
    const name = symbol?.name ?? word
    const line = editor.getModel()!.getPositionAt(offset).lineNumber
    return proposeAndApply(
      `Integrate ${name}`,
      path,
      () => withThoughtLine(path, line, `Looking for where ${name} belongs`, () => rpc('proposeIntegration', { path, offset })),
      undefined,
      true,
      true
    )
  }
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

// The type goes to a file of its own, which opens at the type.
async function moveToFile(title: string, path: string, offset: number) {
  const result = await proposeAndApply(title, path, () => rpc('proposeMoveToFile', { path, offset }), undefined, false)
  const created = result?.createdFiles[0]
  if (!created) return
  const name = created.split(/[\\/]/).pop()!.replace(/\.cs$/i, '')
  const text = monaco.editor.getModel(monaco.Uri.file(created))?.getValue() ?? ''
  const declaration = new RegExp(`\\b(class|struct|record|interface|enum)\\s+${name}\\b`).exec(text)
  await openDocument(created, declaration ? declaration.index + declaration[0].length - name.length : undefined)
}

// The @code block of a .razor file goes to its .razor.cs, which opens.
async function moveCodeBehind(title: string, path: string, offset: number) {
  const result = await applyAcrossFiles(title, path, editor.getModel()!, () => rpc('moveCodeBehind', { path, offset }))
  if (result?.createdFiles.length) await openDocument(result.createdFiles[0])
}

// A change across files: worked out first, shown as a preview, and only applied on Apply. Applied, it is one
// operation, so Ctrl+Z takes it all back; and it is saved, so the disk never holds half of it.
async function proposeAndApply(
  title: string,
  path: string,
  propose: () => Promise<ChangeProposal>,
  repropose?: (choices: SafeDeleteChoices) => Promise<ChangeProposal>,
  preview = true,
  background = false
) {
  const offset = currentOffset()
  const first = background ? await propose() : await whileRequested(title, propose, () => rpc('cancelUserRequest', {}))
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

  // The edits for the file it started from go into that file, also when you are in another one by now.
  if (!monaco.editor.getModel(monaco.Uri.file(path))) await openInBackground(path)
  const sourceModel = monaco.editor.getModel(monaco.Uri.file(path)) ?? editor.getModel()!

  const result = await applyAcrossFiles(title, path, sourceModel, () =>
    rpc('applyProposal', { proposalId: proposal.proposalId, openPaths: loadedPaths() })
  )
  if (!result) return

  // The file you were in got another name (a renamed type): continue in the new one, at the same spot.
  const moved = result.deletedFiles?.some((f) => f.path === path) && result.createdFiles.length === 1
  if (moved) await openDocument(result.createdFiles[0], offset ?? undefined)
  return result
}

// Puts what the server changed in the files the app has open, as one operation, and saves them.
async function applyAcrossFiles(title: string, path: string, sourceModel: monaco.editor.ITextModel, run: () => Promise<MultiFileResult>) {
  lastOperation = null
  const result = await runAndApply(title, run, sourceModel)
  if (!result?.success) return
  // Also when the file it started from did not change, so it can be undone from any file it touched.
  const operation = (lastOperation as Operation | null) ?? record(title, sourceModel, sourceModel.getAlternativeVersionId())

  for (const file of result.openFileEdits) {
    const model = monaco.editor.getModel(monaco.Uri.file(file.path))
    if (!model) continue
    const before = model.getValue()
    const versionBefore = model.getAlternativeVersionId()
    applyEditsTo(model, file.edits)
    operation.others.push({
      path: file.path,
      before,
      after: model.getValue(),
      open: true,
      model,
      versions: { before: versionBefore, after: model.getAlternativeVersionId() }
    })
  }
  for (const file of result.writtenFiles ?? []) operation.others.push({ ...file, open: false })
  for (const file of result.deletedFiles ?? []) {
    forget(file.path)
    operation.deleted.push(file)
  }
  if (result.workspace) renderSidebar(result.workspace)

  if (isOpen(path)) await save(path)
  for (const file of result.openFileEdits) await save(file.path)
  for (const created of result.createdFiles) {
    await openInBackground(created)
    operation.created.push({ path: created, text: await rpc('getDocumentText', { path: created }) })
  }
  return result
}


async function showSelectionActions(path: string, selection: monaco.Selection) {
  const model = editor.getModel()!
  const start = model.getOffsetAt(selection.getStartPosition())
  const length = model.getOffsetAt(selection.getEndPosition()) - start
  const roslyn = await rpc('getActions', { path, offset: start, length })

  const { x, y } = cursorScreenPosition()
  const chosen = await showActionPopup(x, y, 'Selection', [{ id: 'extract-method', title: 'Extract method...' }, ...roslyn], previewOf)
  if (!chosen) {
    editor.focus()
    return
  }
  if (isRoslyn(chosen)) {
    editor.focus()
    return applyRoslyn(chosen, path)
  }
  await extractSelection(path, selection)
}

// Roslyn's own fixes and refactorings (add using, convert to LINQ, ...): worked out on the server, shown beside
// the menu while selected, and applied as a whole like the other changes across files.
const isRoslyn = (action: ActionInfo) => action.id.startsWith('roslyn:')

function previewOf(action: ActionInfo) {
  return isRoslyn(action) ? rpc('proposeCodeAction', { id: action.id, keep: false }) : null
}

function applyRoslyn(action: ActionInfo, path: string) {
  return proposeAndApply(action.title, path, () => rpc('proposeCodeAction', { id: action.id, keep: true }), undefined, false)
}

// Ctrl+R M: Extract method on the selection, straight to its dialog.
export async function extractMethod() {
  const path = currentPath()
  const selection = editor.getSelection()
  if (!path || !selection) return
  if (selection.isEmpty()) {
    setStatus('Select the code to extract first')
    return
  }
  await flushSync()
  await extractSelection(path, selection)
}

async function extractSelection(path: string, selection: monaco.Selection) {
  const model = editor.getModel()!
  const start = model.getOffsetAt(selection.getStartPosition())
  const length = model.getOffsetAt(selection.getEndPosition()) - start

  const analysis = await rpc('analyzeExtractMethod', { path, start, length })
  if (!analysis.success) {
    setStatus(analysis.message ?? 'Nothing to extract in this selection')
    return
  }

  // Extracted right away as NewMethod; then the name is selected in place and typing renames it and its call,
  // and Tab goes on to the parameters.
  const result = await runAndApply('Extract method', () =>
    rpc('extractMethod', {
      path,
      start,
      length,
      apply: true,
      name: 'NewMethod',
      parameterOrder: analysis.parameters.map((p) => p.name),
      visibility: 'private',
      isStatic: analysis.canBeStatic
    })
  )
  if (result?.nameOffsets?.length) startLinkedRename(model, [result.nameOffsets, ...(result.parameterOffsets ?? [])])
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
async function runAndApply<T extends ActionResult>(
  title: string,
  run: () => Promise<T>,
  model: monaco.editor.ITextModel = editor.getModel()!
): Promise<T | null> {
  const version = model.getVersionId()

  const result = await whileRequested(title, run, () => rpc('cancelUserRequest', {}))
  if (!result) {
    setStatus(`${title}: cancelled`)
    return null
  }

  // The edits are offsets into the text as it was; anything typed in the meantime would shift them.
  if (model.isDisposed() || model.getVersionId() !== version) {
    setStatus(`${title}: file changed while waiting, result dropped`)
    return null
  }

  const alternativeBefore = model.getAlternativeVersionId()
  if (model === editor.getModel()) applyEdits(result.edits)
  else applyEditsTo(model, result.edits)
  if (result.edits.length) lastOperation = record(title, model, alternativeBefore)
  setStatus(result.message ?? (result.success ? `${title} done` : `${title} failed`))
  return result
}

// The operation runAndApply recorded last, for a caller that changes more files to add those to it.
let lastOperation: Operation | null = null
