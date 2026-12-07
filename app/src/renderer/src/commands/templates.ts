import { currentPath, flushSync } from '../documents'
import { monaco, onEditor } from '../editor'
import { rpc } from '../rpc'
import { settings } from '../settings'
import type { TemplateContextKind } from '../../../shared/protocol'

// Live templates, like Rider's: type the abbreviation and press Tab (or pick it from the completion list), then
// Tab through the fields. Which ones fit where comes from the server: member templates between the members of a
// type, statement templates among statements. Bodies are Monaco snippets; $TYPE$ is the type the cursor is in.

export interface Template {
  key: string
  description: string
  context: Exclude<TemplateContextKind, 'none'>
  body: string
}

export const defaultTemplates: Template[] = [
  { key: 'prop', description: 'Property', context: 'member', body: 'public ${1:int} ${2:Name} { get; set; }$0' },
  { key: 'propg', description: 'Get-only property', context: 'member', body: 'public ${1:int} ${2:Name} { get; }$0' },
  { key: 'field', description: 'Readonly field', context: 'member', body: 'private readonly ${1:int} ${2:_name};$0' },
  { key: 'ctor', description: 'Constructor', context: 'member', body: 'public $TYPE$(${1})\n{\n\t$0\n}' },
  { key: 'method', description: 'Method', context: 'member', body: '${1:public} ${2:void} ${3:Name}(${4})\n{\n\t$0\n}' },
  { key: 'if', description: 'if statement', context: 'statement', body: 'if (${1:condition})\n{\n\t$0\n}' },
  { key: 'else', description: 'else block', context: 'statement', body: 'else\n{\n\t$0\n}' },
  { key: 'foreach', description: 'foreach loop', context: 'statement', body: 'foreach (var ${2:item} in ${1:collection})\n{\n\t$0\n}' },
  { key: 'for', description: 'for loop', context: 'statement', body: 'for (var ${1:i} = 0; ${1:i} < ${2:length}; ${1:i}++)\n{\n\t$0\n}' },
  { key: 'while', description: 'while loop', context: 'statement', body: 'while (${1:condition})\n{\n\t$0\n}' },
  { key: 'try', description: 'try/catch', context: 'statement', body: 'try\n{\n\t$0\n}\ncatch (${1:Exception} ${2:e})\n{\n}' },
  { key: 'using', description: 'using statement', context: 'statement', body: 'using (${1:resource})\n{\n\t$0\n}' },
  { key: 'cw', description: 'Console.WriteLine', context: 'statement', body: 'Console.WriteLine($0);' }
]

// The ones from Settings, or the built-in ones.
function templates() {
  return settings().templates ?? defaultTemplates
}

function bodyOf(template: Template, typeName: string | null) {
  return template.body.replaceAll('$TYPE$', typeName ?? 'Type')
}

// For the completion list: the templates that fit, on top when their key is typed exactly.
export function templateItems(context: TemplateContextKind, typeName: string | null, range: monaco.IRange): monaco.languages.CompletionItem[] {
  return templates()
    .filter((t) => t.context === context && (t.key !== 'ctor' || typeName))
    .map((t) => ({
      label: { label: t.key, description: t.description },
      kind: monaco.languages.CompletionItemKind.Snippet,
      insertText: bodyOf(t, typeName),
      insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
      documentation: { value: `\`\`\`csharp\n${bodyOf(t, typeName).replace(/\$\{\d+:([^}]*)\}/g, '$1').replace(/\$\{?\d+\}?/g, '')}\n\`\`\`` },
      filterText: t.key,
      sortText: '!' + t.key,
      range
    }))
}

// Tab right after an abbreviation, when no list is open: expand it if it fits here, otherwise a normal Tab.
export function registerTemplateTab() {
  onEditor(addTemplateTab)
}

function addTemplateTab(editor: monaco.editor.IStandaloneCodeEditor) {
  editor.addAction({
    id: 'ide.expandTemplate',
    label: 'Expand live template',
    keybindings: [monaco.KeyCode.Tab],
    precondition: 'editorTextFocus && !editorReadonly && !suggestWidgetVisible && !inSnippetMode && !editorHasSelection && !ideLinkedRename',
    run: async () => {
      const model = editor.getModel()
      const position = editor.getPosition()
      const path = currentPath()
      const word = model && position ? model.getWordUntilPosition(position) : null
      const candidates = templates().filter((t) => t.key === word?.word)
      if (!model || !position || !path || !word || candidates.length === 0) {
        editor.trigger('keyboard', 'tab', null)
        return
      }

      await flushSync()
      const { context, typeName } = await rpc('getTemplateContext', { path, offset: model.getOffsetAt(position) })
      const template = candidates.find((t) => t.context === context && (t.key !== 'ctor' || typeName))
      if (!template) {
        editor.trigger('keyboard', 'tab', null)
        return
      }

      const controller = editor.getContribution('snippetController2') as unknown as {
        insert: (template: string, options: { overwriteBefore: number }) => void
      }
      controller.insert(bodyOf(template, typeName), { overwriteBefore: word.word.length })
    }
  })
}
