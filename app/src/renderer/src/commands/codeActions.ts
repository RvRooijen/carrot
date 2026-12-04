import { currentPath, flushSync } from '../documents'
import { applyEdits, currentOffset, cursorScreenPosition, editor } from '../editor'
import { rpc } from '../rpc'
import { showActionPopup } from '../ui/actionPopup'
import { showMethodDialog } from '../ui/methodDialog'
import { setStatus } from '../ui/status'
import type { ActionResult } from '../../../shared/protocol'

// Alt+Enter: actions for the symbol under the cursor.
export async function showSymbolActions() {
  const path = currentPath()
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
