import { currentPath, flushSync } from '../documents'
import { editor, monaco, pathOf } from '../editor'
import { rpc } from '../rpc'

// IntelliSense: parameter hints while typing a call, and Roslyn's completion list, filtered and sorted by Monaco as you type. The details of an item
// (documentation, and edits like a using for a type from another namespace) are fetched when it is selected.

const kinds: Record<string, monaco.languages.CompletionItemKind> = {
  method: monaco.languages.CompletionItemKind.Method,
  property: monaco.languages.CompletionItemKind.Property,
  field: monaco.languages.CompletionItemKind.Field,
  event: monaco.languages.CompletionItemKind.Event,
  variable: monaco.languages.CompletionItemKind.Variable,
  constant: monaco.languages.CompletionItemKind.Constant,
  class: monaco.languages.CompletionItemKind.Class,
  struct: monaco.languages.CompletionItemKind.Struct,
  interface: monaco.languages.CompletionItemKind.Interface,
  enum: monaco.languages.CompletionItemKind.Enum,
  enumMember: monaco.languages.CompletionItemKind.EnumMember,
  function: monaco.languages.CompletionItemKind.Function,
  typeParameter: monaco.languages.CompletionItemKind.TypeParameter,
  module: monaco.languages.CompletionItemKind.Module,
  keyword: monaco.languages.CompletionItemKind.Keyword,
  snippet: monaco.languages.CompletionItemKind.Snippet,
  text: monaco.languages.CompletionItemKind.Text
}

// The documentation of the selected item is always shown. Monaco hides it until asked for with Ctrl+Space and
// has no option for that, so it is set through the widget, and the widget can no longer hide it. The close
// button and the "read more" arrow are gone too (style.css).
function showDetailsByDefault() {
  const controller = editor.getContribution('editor.contrib.suggestController') as unknown as {
    widget?: { value?: { _setDetailsVisible?: (visible: boolean) => void; toggleDetails?: () => void } }
  } | null
  const widget = controller?.widget?.value
  widget?._setDetailsVisible?.(true)
  if (widget) widget.toggleDetails = () => widget._setDetailsVisible?.(true)
}

interface Item extends monaco.languages.CompletionItem {
  listId: number
  index: number
  model: monaco.editor.ITextModel
}

export function registerCompletion() {
  showDetailsByDefault()
  monaco.languages.registerCompletionItemProvider('csharp', {
    triggerCharacters: ['.'],

    async provideCompletionItems(model, position, context) {
      const path = pathOf(model.uri)
      if (!path) return { suggestions: [] }

      if (model === editor.getModel() && path === currentPath()) await flushSync()
      const trigger = context.triggerKind === monaco.languages.CompletionTriggerKind.TriggerCharacter ? (context.triggerCharacter ?? null) : null
      const list = await rpc('getCompletions', { path, offset: model.getOffsetAt(position), triggerCharacter: trigger })

      const start = model.getPositionAt(list.spanStart)
      const end = model.getPositionAt(list.spanStart + list.spanLength)
      const range = new monaco.Range(start.lineNumber, start.column, end.lineNumber, Math.max(end.column, position.column))

      const suggestions: Item[] = list.items.map((entry, index) => ({
        label: { label: entry.label, detail: entry.labelSuffix ?? undefined, description: entry.description ?? undefined },
        kind: kinds[entry.kind] ?? monaco.languages.CompletionItemKind.Text,
        insertText: entry.label,
        filterText: entry.filterText,
        sortText: entry.sortText,
        preselect: entry.preselect,
        range,
        listId: list.listId,
        index,
        model
      }))
      return { suggestions }
    },

    async resolveCompletionItem(item) {
      const { listId, index, model } = item as Item
      const details = await rpc('getCompletionDetails', { listId, index })

      if (details.documentation) {
        const [signature, ...rest] = details.documentation.split(/\r?\n/)
        item.documentation = { value: `\`\`\`csharp\n${signature}\n\`\`\`\n\n${rest.join('\n')}` }
      }
      if (details.insertText) item.insertText = details.insertText
      if (details.additionalEdits.length && !model.isDisposed()) {
        item.additionalTextEdits = details.additionalEdits.map((edit) => {
          const start = model.getPositionAt(edit.start)
          const end = model.getPositionAt(edit.start + edit.length)
          return { range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column), text: edit.newText }
        })
      }
      return item
    }
  })
}

export function registerSignatureHelp() {
  monaco.languages.registerSignatureHelpProvider('csharp', {
    signatureHelpTriggerCharacters: ['(', ','],
    signatureHelpRetriggerCharacters: [')'],

    async provideSignatureHelp(model, position) {
      const path = pathOf(model.uri)
      if (!path) return null

      if (model === editor.getModel() && path === currentPath()) await flushSync()
      const help = await rpc('getSignatureHelp', { path, offset: model.getOffsetAt(position) })
      if (!help) return null

      return {
        value: {
          signatures: help.signatures.map((signature) => ({
            label: signature.label,
            documentation: signature.documentation ?? undefined,
            parameters: signature.parameters.map((p) => ({
              label: [p.start, p.end] as [number, number],
              documentation: p.documentation ?? undefined
            }))
          })),
          activeSignature: help.activeSignature,
          activeParameter: help.activeParameter
        },
        dispose() {}
      }
    }
  })
}
