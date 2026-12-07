import { elementAt, previewMarkdown } from '../cssPreview'
import { currentPath, flushSync } from '../documents'
import { editor, monaco, pathOf } from '../editor'
import { inCodeBlock } from '../markup'
import { isVoid } from '../razorHtml'
import { rpc } from '../rpc'
import { classRulesText, parseStyles, tagRulesText, type Styles } from '../styles'
import type { ElementUsage } from '../../../shared/protocol'

// Completion after `<`: the HTML tags, and the elements with classes the project already uses (`div.card`), which
// go in with their class attribute. The details show what the element looks like.

const tags = (
  'a abbr address article aside audio b blockquote br button canvas caption code col colgroup datalist dd details dialog div dl dt em ' +
  'fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr i iframe img input label legend li link main mark menu meta meter nav ' +
  'ol optgroup option output p picture pre progress section select small source span strong sub summary sup svg table tbody td template ' +
  'textarea tfoot th thead time tr u ul video'
).split(' ')

// Attributes an element is not much without, as a snippet.
const attributes: Record<string, string> = {
  a: ' href="$1"',
  img: ' src="$1" alt="$2"',
  input: ' type="${1:text}"',
  label: ' for="$1"'
}

interface Item extends monaco.languages.CompletionItem {
  tag: string
  usage: ElementUsage | null
  text: string
  tagStart: number
  styles: Styles
}

export function registerHtmlElements() {
  monaco.languages.registerCompletionItemProvider(['html', 'razor'], {
    triggerCharacters: ['<'],

    async provideCompletionItems(model, position) {
      const path = pathOf(model.uri)
      const text = model.getValue()
      const offset = model.getOffsetAt(position)
      // Not after a name, where it is a type argument: List<string>.
      const typed = /(?:^|[^\w<])<([a-z][\w.-]*)?$/i.exec(text.slice(Math.max(0, offset - 200), offset))
      if (!path || !typed || inCodeBlock(text.slice(0, offset))) return { suggestions: [] }

      const name = typed[1] ?? ''
      const after = text.slice(offset)
      const restOfName = /^[\w.-]*/.exec(after)![0]
      // The name of a tag that is already there: only that changes.
      const isExisting = /^(?:\s+[\w@:-]+\s*=|\s*\/?>)/.test(after.slice(restOfName.length))
      const range = {
        insert: new monaco.Range(position.lineNumber, position.column - name.length, position.lineNumber, position.column),
        replace: new monaco.Range(position.lineNumber, position.column - name.length, position.lineNumber, position.column + restOfName.length)
      }

      if (model === editor.getModel() && path === currentPath()) await flushSync()
      const [sheets, usages] = await Promise.all([rpc('getStylesheets', { path }), isExisting ? [] : rpc('getMarkupElements', { path })])
      const shared = { range, text, tagStart: offset - name.length - 1, styles: parseStyles(sheets, text) }

      const plain: Item[] = tags.map((tag) => ({
        ...shared,
        label: tag,
        kind: monaco.languages.CompletionItemKind.Property,
        insertText: isExisting ? tag : snippet(tag, ''),
        insertTextRules: isExisting ? undefined : monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
        sortText: tag,
        tag,
        usage: null
      }))
      const used: Item[] = usages.map((usage, index) => ({
        ...shared,
        label: { label: `${usage.tag}.${usage.classes.replace(/ /g, '.')}`, description: usage.path.split(/[\\/]/).pop() },
        kind: monaco.languages.CompletionItemKind.Class,
        insertText: snippet(usage.tag, usage.classes),
        insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
        // Below the tag itself, most used first.
        sortText: `${usage.tag} ${String(index).padStart(4, '0')}`,
        tag: usage.tag,
        usage
      }))
      return { suggestions: [...plain, ...used] }
    },

    async resolveCompletionItem(item) {
      const { tag, usage, text, tagStart, styles } = item as Item
      const classes = usage?.classes.split(' ') ?? []
      const css = usage ? classes.map((name) => classRulesText(styles, name)).filter(Boolean).join('\n\n') : tagRulesText(styles, tag)
      item.documentation = await previewMarkdown(styles, elementAt(text, tagStart, tag, usage ? await exampleOf(usage) : undefined), classes, css)
      return item
    }
  })
}

async function exampleOf(usage: ElementUsage) {
  const example = (await rpc('getDocumentText', { path: usage.path })).slice(usage.offset)
  // The file can have changed since the list was made.
  return example.startsWith(`<${usage.tag}`) ? example : undefined
}

function snippet(tag: string, classes: string) {
  const start = `${tag}${classes && ` class="${classes.replace(/[$}\\]/g, '\\$&')}"`}${attributes[tag] ?? ''}`
  return isVoid(tag) ? `${start} />$0` : `${start}>$0</${tag}>`
}
