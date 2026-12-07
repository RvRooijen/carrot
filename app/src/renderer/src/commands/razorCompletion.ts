import { monaco } from '../editor'

// What completion in a .razor or .cshtml file has besides Roslyn's list: the words Razor itself knows after an @.

const snippets: Record<string, string> = {
  if: 'if (${1:condition})\n{\n\t$0\n}',
  foreach: 'foreach (var ${2:item} in ${1:collection})\n{\n\t$0\n}',
  for: 'for (var ${1:i} = 0; ${1:i} < ${2:length}; ${1:i}++)\n{\n\t$0\n}',
  while: 'while (${1:condition})\n{\n\t$0\n}',
  switch: 'switch (${1:value})\n{\n\tcase ${2:option}:\n\t\t$0\n\t\tbreak;\n}',
  code: 'code {\n\t$0\n}'
}

const directives = ['attribute', 'implements', 'inherits', 'inject', 'layout', 'namespace', 'page', 'rendermode', 'typeparam', 'using']
const viewDirectives = ['addTagHelper', 'attribute', 'inherits', 'inject', 'model', 'namespace', 'page', 'section', 'using']

// range: the word being typed.
export function razorKeywords(model: monaco.editor.ITextModel, range: monaco.IRange): monaco.languages.CompletionItem[] {
  const before = model.getLineContent(range.startLineNumber).slice(0, range.startColumn - 1)
  if (!/(?:^|[^\w@])@$/.test(before)) return []

  const isView = model.uri.path.toLowerCase().endsWith('.cshtml')
  const flow = Object.keys(snippets).filter((word) => word !== 'code' || !isView)
  // Directives are only at the start of a line.
  const own = /^\s*@$/.test(before) ? (isView ? viewDirectives : directives) : []
  return [
    ...flow.map((word) => ({
      label: word,
      kind: monaco.languages.CompletionItemKind.Keyword,
      insertText: snippets[word],
      insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
      range
    })),
    ...own.map((word) => ({ label: word, kind: monaco.languages.CompletionItemKind.Keyword, insertText: `${word} `, range }))
  ]
}

// In @onclick="Save" a method goes in by name, not as a call. before: the line up to the word.
export function takesMethodName(before: string) {
  return /(?:@on[\w:-]+|\bOn[A-Z]\w*|\w(?:Changed|Callback)|@bind[\w-]*:(?:after|set))\s*=\s*"@?$/.test(before)
}
