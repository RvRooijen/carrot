import { currentPath, flushSync, openDocument } from '../documents'
import { currentOffset, editor, getOrCreateModel, markReadOnly, monaco, pathOf } from '../editor'
import { rpc } from '../rpc'
import { whileRequested } from '../ui/busy'
import { setStatus } from '../ui/status'
import { showUsages } from '../ui/usagesView'

// Go to definition through Monaco's own definition support, so F12 and Ctrl+click (with its underline) work as usual.
// Monaco can only show models it has, so the target file is loaded first; opening it goes through openDocument.
export function registerNavigation() {
  monaco.languages.registerDefinitionProvider('csharp', {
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
