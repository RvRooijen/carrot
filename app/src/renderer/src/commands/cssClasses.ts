import { classAttributeAt, previewMarkdown, type ClassAttribute } from '../cssPreview'
import { currentPath, flushSync } from '../documents'
import { editor, monaco, pathOf } from '../editor'
import { rpc } from '../rpc'
import { classRulesText, parseStyles, type Styles } from '../styles'

// Completion of CSS classes in a class attribute. The details of an item show the element with that class
// added, and the rules behind it.

interface Item extends monaco.languages.CompletionItem {
  name: string
  attribute: ClassAttribute
  styles: Styles
}

export function registerCssClasses() {
  monaco.languages.registerCompletionItemProvider(['html', 'razor'], {
    triggerCharacters: ['"', "'", ' '],

    async provideCompletionItems(model, position) {
      const path = pathOf(model.uri)
      const text = model.getValue()
      const attribute = classAttributeAt(text, model.getOffsetAt(position))
      if (!path || !attribute) return { suggestions: [] }

      const start = model.getPositionAt(attribute.start)
      const end = model.getPositionAt(attribute.end)
      const insert = new monaco.Range(start.lineNumber, start.column, position.lineNumber, position.column)
      const replace = new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column)

      if (model === editor.getModel() && path === currentPath()) await flushSync()
      const styles = parseStyles(await rpc('getStylesheets', { path }), text)

      const suggestions: Item[] = [...styles.classes]
        .filter(([name]) => !attribute.otherClasses.includes(name))
        .map(([name, rules]) => ({
          label: { label: name, description: rules[0].source },
          kind: monaco.languages.CompletionItemKind.Class,
          insertText: name,
          range: { insert, replace },
          name,
          attribute,
          styles
        }))
      return { suggestions }
    },

    async resolveCompletionItem(item) {
      const { name, attribute, styles } = item as Item
      item.documentation = await previewMarkdown(styles, attribute, [...attribute.otherClasses, name], classRulesText(styles, name))
      return item
    }
  })
}
