import { currentPath, flushSync } from '../documents'
import { editor, monaco, pathOf } from '../editor'
import { rpc } from '../rpc'

// Types, parameters, locals, methods and fields/properties in their own color, from what Roslyn knows about each name.
const kinds = ['roslyn-type', 'roslyn-interface', 'roslyn-parameter', 'roslyn-local', 'roslyn-method', 'roslyn-member']

export function registerSemanticColors() {
  monaco.languages.registerDocumentSemanticTokensProvider('csharp', {
    getLegend: () => ({ tokenTypes: kinds, tokenModifiers: [] }),

    async provideDocumentSemanticTokens(model) {
      const path = pathOf(model.uri)
      if (!path) return null

      // The server has to have the text as it is now, or the positions are off.
      if (model === editor.getModel() && path === currentPath()) await flushSync()
      const version = model.getVersionId()
      const result = await rpc('getClassifications', { path })
      if (model.isDisposed() || model.getVersionId() !== version) return null

      // Monaco wants each token relative to the one before it: line, column, length, kind, modifiers.
      const data: number[] = []
      let previousLine = 0
      let previousColumn = 0
      for (let i = 0; i < result.starts.length; i++) {
        const position = model.getPositionAt(result.starts[i])
        const line = position.lineNumber - 1
        const column = position.column - 1
        data.push(line - previousLine, line === previousLine ? column - previousColumn : column, result.lengths[i], result.kinds[i], 0)
        previousLine = line
        previousColumn = column
      }
      return { data: new Uint32Array(data) }
    },

    releaseDocumentSemanticTokens() {}
  })
}
