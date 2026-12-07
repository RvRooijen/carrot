import { currentPath, flushSync } from '../documents'
import { editor, monaco, pathOf } from '../editor'
import { rpc } from '../rpc'

// The tooltip on a name: its signature and documentation, from Roslyn. Problems on the same spot show with it,
// as Monaco puts the markers in the same hover.
export function registerHover() {
  monaco.languages.registerHoverProvider(['csharp', 'razor'], {
    async provideHover(model, position) {
      const path = pathOf(model.uri)
      if (!path) return null

      if (model === editor.getModel() && path === currentPath()) await flushSync()
      const result = await rpc('getHover', { path, offset: model.getOffsetAt(position) })
      if (!result.markdown) return null

      const start = model.getPositionAt(result.spanStart)
      const end = model.getPositionAt(result.spanStart + result.spanLength)
      return {
        contents: [{ value: result.markdown }],
        range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column)
      }
    }
  })
}
