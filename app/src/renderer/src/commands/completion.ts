import { currentPath, flushSync } from '../documents'
import { editor, monaco, onEditor, pathOf } from '../editor'
import { rpc } from '../rpc'
import type { CompletionEntry } from '../../../shared/protocol'
import { razorKeywords, takesMethodName } from './razorCompletion'
import { templateItems } from './templates'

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

type SuggestController = {
  widget?: {
    value?: {
      _setDetailsVisible?: (visible: boolean) => void
      toggleDetails?: () => void
      getFocusedItem?: () => { item: { completion: monaco.languages.CompletionItem } } | undefined
    }
  }
  acceptSelectedSuggestion(keepAlternativeSuggestions: boolean, alternativeOverwrite: boolean): void
}

type Editor = monaco.editor.IStandaloneCodeEditor

function suggestController(editor: Editor) {
  return editor.getContribution('editor.contrib.suggestController') as unknown as SuggestController | null
}

// The documentation of the selected item is always shown. Monaco hides it until asked for with Ctrl+Space and
// has no option for that, so it is set through the widget, and the widget can no longer hide it. The close
// button and the "read more" arrow are gone too (style.css).
function showDetailsByDefault(editor: Editor) {
  const widget = suggestController(editor)?.widget?.value
  widget?._setDetailsVisible?.(true)
  if (widget) widget.toggleDetails = () => widget._setDetailsVisible?.(true)
}

interface Item extends monaco.languages.CompletionItem {
  listId: number
  index: number
  model: monaco.editor.ITextModel
  commit: string | null
  name: string
}

// Characters that may open a list; Roslyn decides whether one does here (a space after `new`, `<` in a doc
// comment, `{` of an object initializer).
const triggerCharacters = ['.', ' ', '<', '#', '(', '[', ',', ':', '>', '{']

// Typing a commit character accepts the selected item and is then typed itself. Monaco's own commit characters
// would put it inside the parentheses of a method (`Find(;)`), so they are handled here: `(` and what passes a
// method group get the bare name, `;` and `.` a call.
function acceptOnCommitCharacters(editor: Editor) {
  const controller = suggestController(editor)
  const typing = editor as unknown as { onWillType(listener: (text: string) => void): monaco.IDisposable }
  typing.onWillType((text) => {
    const item = controller?.widget?.value?.getFocusedItem?.()?.item.completion as Item | undefined
    const character = text[text.length - 1]
    if (!controller || !item?.commit?.includes(character)) return

    // Nothing typed since the list opened: the character is meant for the code, not for the list.
    const position = editor.getPosition()
    const range = item.range as monaco.IRange
    if (!position || position.lineNumber !== range.startLineNumber || position.column <= range.startColumn) return

    if (item.insertText === `${escapeSnippet(item.name)}($0)`) {
      item.insertText = character === ';' || character === '.' ? `${escapeSnippet(item.name)}()` : escapeSnippet(item.name)
      item.command = undefined
    }
    controller.acceptSelectedSuggestion(false, false)
  })
}

export function registerCompletion() {
  onEditor(showDetailsByDefault)
  onEditor(acceptOnCommitCharacters)
  monaco.languages.registerCompletionItemProvider('csharp', { triggerCharacters, ...provider })
  // The server tells the C# in a Razor file from the markup. Less opens a list there, as a space is mostly just text.
  monaco.languages.registerCompletionItemProvider('razor', { triggerCharacters: ['.', '@'], ...provider })
}

const provider: monaco.languages.CompletionItemProvider = {
  async provideCompletionItems(model, position, context) {
    const path = pathOf(model.uri)
    if (!path) return { suggestions: [] }

    if (model === editor.getModel() && path === currentPath()) await flushSync()
    const trigger = context.triggerKind === monaco.languages.CompletionTriggerKind.TriggerCharacter ? (context.triggerCharacter ?? null) : null
    const list = await rpc('getCompletions', { path, offset: model.getOffsetAt(position), triggerCharacter: trigger })

    const start = model.getPositionAt(list.spanStart)
    const end = model.getPositionAt(list.spanStart + list.spanLength)
    const range = new monaco.Range(start.lineNumber, start.column, end.lineNumber, Math.max(end.column, position.column))

    // A method goes in with its parentheses and the cursor between them, unless they are already there.
    const followedByParenthesis = model.getValueInRange(new monaco.Range(end.lineNumber, end.column, end.lineNumber, end.column + 1)) === '('
    const isRazor = model.getLanguageId() === 'razor'
    const nameOnly = isRazor && takesMethodName(model.getLineContent(start.lineNumber).slice(0, start.column - 1))
    const withParentheses = (entry: CompletionEntry) => entry.kind === 'method' && !followedByParenthesis && !nameOnly

    // Live templates that fit here go in the same list.
    const templatesHere = () => {
      const word = model.getWordUntilPosition(position)
      const templateRange = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, position.column)
      return templateItems(list.context, list.typeName, templateRange)
    }

    const suggestions: Item[] = list.items.map((entry, index) => ({
      label: { label: entry.label, detail: entry.labelSuffix ?? undefined, description: entry.description ?? undefined },
      kind: kinds[entry.kind] ?? monaco.languages.CompletionItemKind.Text,
      insertText: withParentheses(entry) ? `${escapeSnippet(entry.label)}($0)` : entry.label,
      insertTextRules: withParentheses(entry) ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
      command: withParentheses(entry) ? { id: 'editor.action.triggerParameterHints', title: 'Parameter hints' } : undefined,
      filterText: entry.filterText,
      sortText: entry.sortText,
      preselect: entry.preselect,
      range,
      listId: list.listId,
      index,
      model,
      commit: entry.commitCharacters,
      name: entry.label
    }))
    if (isRazor) return { suggestions: [...razorKeywords(model, range), ...templatesHere(), ...suggestions] }
    if (trigger !== null && trigger !== '.') return { suggestions }
    return { suggestions: [...templatesHere(), ...suggestions] }
  },

  async resolveCompletionItem(item) {
    const { listId, index, model } = item as Item
    const details = await rpc('getCompletionDetails', { listId, index })

    if (details.documentation) {
      const [signature, ...rest] = details.documentation.split(/\r?\n/)
      item.documentation = { value: `\`\`\`csharp\n${signature}\n\`\`\`\n\n${rest.join('\n')}` }
    }
    // A plain name keeps the parentheses added above; a change of its own (an override, ...) replaces it.
    const label = typeof item.label === 'string' ? item.label : item.label.label
    if (details.insertText && details.insertText !== label) {
      item.insertText = details.insertText
      // Roslyn already indented it for where it goes.
      item.insertTextRules = monaco.languages.CompletionItemInsertTextRule.KeepWhitespace
      item.command = undefined
    }
    if (details.additionalEdits.length && !model.isDisposed()) {
      item.additionalTextEdits = details.additionalEdits.map((edit) => {
        const start = model.getPositionAt(edit.start)
        const end = model.getPositionAt(edit.start + edit.length)
        return { range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column), text: edit.newText }
      })
    }
    return item
  }
}

export function registerSignatureHelp() {
  monaco.languages.registerSignatureHelpProvider(['csharp', 'razor'], {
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

// $ and } mean something in a snippet.
function escapeSnippet(text: string) {
  return text.replace(/[$}\\]/g, '\\$&')
}
