import { monaco } from '../editor'
import { rpc } from '../rpc'

// Types, parameters, locals, methods and fields/properties in their own color, from what Roslyn knows about
// each name. Applied as decorations on the file's model as soon as the file opens and after every edit reaches
// the server; they stay on the model, so switching tabs shows them at once. (Monaco's semantic tokens wait
// for their own debounce first, which showed as a flash of uncolored code on every open.) Colors: style.css.

// The last four only come for the C# in a Razor file, which Monaco does not color itself.
const classes = ['roslyn-type', 'roslyn-interface', 'roslyn-parameter', 'roslyn-local', 'roslyn-method', 'roslyn-member', 'roslyn-keyword', 'roslyn-string', 'roslyn-number', 'roslyn-comment']
const applied = new WeakMap<monaco.editor.ITextModel, string[]>()

export async function refreshColors(path: string) {
  const model = monaco.editor.getModel(monaco.Uri.file(path))
  if (!model) return

  const version = model.getVersionId()
  const result = await rpc('getClassifications', { path })
  // Offsets belong to the text as it was; a newer refresh follows any edit.
  if (model.isDisposed() || model.getVersionId() !== version) return

  const decorations = result.starts.map((start, i) => {
    const from = model.getPositionAt(start)
    const to = model.getPositionAt(start + result.lengths[i])
    return {
      range: new monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column),
      options: {
        inlineClassName: classes[result.kinds[i]],
        stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges
      }
    }
  })
  applied.set(model, model.deltaDecorations(applied.get(model) ?? [], decorations))
}
