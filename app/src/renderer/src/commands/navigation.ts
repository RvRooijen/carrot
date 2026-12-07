import { currentPath, flushSync, openDocument } from '../documents'
import type { DefinitionTarget } from '../../../shared/protocol'
import { currentOffset, cursorScreenPosition, editor, getOrCreateModel, markReadOnly, monaco, onEditor, pathOf } from '../editor'
import { showActionPopup } from '../ui/actionPopup'
import { rpc } from '../rpc'
import { whileRequested } from '../ui/busy'
import { setStatus } from '../ui/status'
import { showUsages } from '../ui/usagesView'

// Go to definition through Monaco's own definition support, so F12 and Ctrl+click (with its underline) work as usual.
// Monaco can only show models it has, so the target file is loaded first; opening it goes through openDocument.
export function registerNavigation() {
  monaco.languages.registerDefinitionProvider(['csharp', 'razor', 'html', 'css'], {
    async provideDefinition(model, position) {
      const path = pathOf(model.uri)
      if (!path) return null

      if (model === editor.getModel()) await flushSync()
      const result = await rpc('goToDefinition', { path, offset: model.getOffsetAt(position) })
      if (!result.path) return null

      if (result.readOnly) markReadOnly(result.path)
      const target =
        monaco.editor.getModel(monaco.Uri.file(result.path)) ??
        getOrCreateModel(result.path, await rpc('getDocumentText', { path: result.path }))
      const at = result.line > 0 ? new monaco.Position(result.line, result.column || 1) : target.getPositionAt(result.offset)
      return { uri: target.uri, range: new monaco.Range(at.lineNumber, at.column, at.lineNumber, at.column) }
    }
  })

  monaco.editor.registerEditorOpener({
    openCodeEditor(_source, resource, selectionOrPosition) {
      const path = pathOf(resource)
      if (!path) return false

      const at =
        selectionOrPosition && 'startLineNumber' in selectionOrPosition
          ? { line: selectionOrPosition.startLineNumber, column: selectionOrPosition.startColumn }
          : selectionOrPosition
            ? { line: selectionOrPosition.lineNumber, column: selectionOrPosition.column }
            : undefined
      openDocument(path, at)
      return true
    }
  })
}

// F12 and Ctrl+click. Monaco's definition provider above stays for the underline while holding Ctrl; going
// there is done here, so an interface can offer its implementations to choose from first.
export async function goToDefinition() {
  const path = currentPath()
  const offset = currentOffset()
  if (!path || offset === null) return

  await flushSync()
  const { targets, message } = await rpc('getDefinitionTargets', { path, offset })
  if (targets.length === 0) {
    setStatus(message ?? 'No definition found')
    return
  }

  let target: DefinitionTarget | undefined = targets[0]
  if (targets.length > 1) {
    const { x, y } = cursorScreenPosition()
    const chosen = await showActionPopup(x, y, 'Go to', targets.map((t, i) => ({ id: String(i), title: t.label, detail: t.detail })))
    editor.focus()
    target = chosen ? targets[Number(chosen.id)] : undefined
  }
  if (!target) return

  if (target.readOnly) markReadOnly(target.path)
  await openDocument(target.path, target.line > 0 ? { line: target.line, column: target.column || 1 } : target.offset)
}

// Ctrl+click goes through goToDefinition too: the click is taken before Monaco's own handling sees it.
export function interceptCtrlClick() {
  onEditor(intercept)
}

function intercept(editor: monaco.editor.IStandaloneCodeEditor) {
  const container = editor.getContainerDomNode()
  const take = (e: PointerEvent | MouseEvent) => {
    if (e.button !== 0 || !e.ctrlKey || e.shiftKey || e.altKey) return false
    const target = editor.getTargetAtClientPoint(e.clientX, e.clientY)
    if (target?.type !== monaco.editor.MouseTargetType.CONTENT_TEXT || !target.position) return false
    e.preventDefault()
    e.stopPropagation()
    return target.position
  }
  container.addEventListener(
    'pointerdown',
    (e) => {
      const position = take(e)
      if (!position) return
      editor.setPosition(position)
      editor.focus()
      goToDefinition()
    },
    true
  )
  container.addEventListener('mousedown', (e) => take(e), true)
}

// Shift+F12.
export async function findUsages() {
  const path = currentPath()
  const offset = currentOffset()
  if (!path || offset === null) return

  await flushSync()
  const result = await whileRequested('Finding usages', () => rpc('findUsages', { path, offset }))
  if (!result) return
  if (!result.symbolName || result.message) {
    setStatus(result.message ?? 'No symbol at the cursor')
    return
  }

  showUsages(result, (usage) => openDocument(usage.path, usage.offset))
  setStatus(`${result.usages.length} usages of ${result.symbolName}`)
}
