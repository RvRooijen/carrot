import type { Stylesheet } from '../../shared/protocol'

// Stylesheets parsed by the browser itself, and which classes and tags are in them.

export interface StyleRule {
  rule: CSSStyleRule
  // The @media, @layer, ... it is in, outermost first.
  groups: string[]
  // Name of the file it is from.
  source: string
}

export interface Styles {
  // In the order they apply. The path of a <style> block is not a file.
  sheets: { path: string; sheet: CSSStyleSheet }[]
  classes: Map<string, StyleRule[]>
  // Rules for a tag as such, like `h1` or `h1, h2`.
  tags: Map<string, StyleRule[]>
}

// A list opens on about every word, and the stylesheets are mostly the same as the last time.
let parsed = new Map<string, { text: string; sheet: CSSStyleSheet }>()
let last: Styles | null = null

// markup: the file itself, for its <style> blocks.
export function parseStyles(files: Stylesheet[], markup: string): Styles {
  const own = [...markup.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)]
    // Razor writes the @ of @media as @@.
    .map((match, index) => ({ path: `<style> ${index + 1}`, text: match[1].replace(/@@/g, '@') }))

  const next: typeof parsed = new Map()
  for (const { path, text } of [...files, ...own]) {
    const known = parsed.get(path)
    if (known?.text === text) {
      next.set(path, known)
      continue
    }
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(text)
    next.set(path, { text, sheet })
  }

  const before = [...parsed.values()]
  const now = [...next.values()]
  if (last && before.length === now.length && now.every((entry, index) => entry === before[index])) return last

  const styles: Styles = { sheets: [...next].map(([path, { sheet }]) => ({ path, sheet })), classes: new Map(), tags: new Map() }
  for (const [path, { sheet }] of next) collect(sheet.cssRules, [], path.split(/[\\/]/).pop()!, styles)
  parsed = next
  last = styles
  return last
}

function collect(rules: CSSRuleList, groups: string[], source: string, styles: Styles) {
  for (const rule of rules) {
    if (rule instanceof CSSStyleRule) {
      const found = { rule, groups, source }
      for (const name of classNames(rule.selectorText)) add(styles.classes, name, found)
      for (const selector of rule.selectorText.split(/,\s*/)) if (/^[a-z][a-z0-9-]*$/.test(selector)) add(styles.tags, selector, found)
      if (rule.cssRules.length) collect(rule.cssRules, [...groups, rule.selectorText], source, styles)
    } else if (rule instanceof CSSGroupingRule) {
      collect(rule.cssRules, [...groups, groupHeader(rule)], source, styles)
    }
  }
}

function add(map: Map<string, StyleRule[]>, name: string, rule: StyleRule) {
  const list = map.get(name)
  if (list) list.push(rule)
  else map.set(name, [rule])
}

// `@media (min-width: 600px)` of a whole @media rule.
export function groupHeader(rule: CSSGroupingRule) {
  return rule.cssText.slice(0, rule.cssText.indexOf('{')).trim()
}

function classNames(selector: string) {
  const withoutStrings = selector.replace(/"(?:[^"\\]|\\.)*"/g, '""')
  const names = [...withoutStrings.matchAll(/\.((?:[\w-]|[^\x00-\x7f]|\\[0-9a-f]{1,6}\s?|\\.)+)/gi)].map((match) =>
    match[1].replace(/\\(?:([0-9a-f]{1,6})\s?|(.))/gi, (_, hex, character) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : character))
  )
  return new Set(names)
}

const maxRules = 5

// The rules of a class as CSS to read, the ones for just that class first.
export function classRulesText(styles: Styles, name: string) {
  return rulesText(styles.classes.get(name) ?? [], `.${CSS.escape(name)}`)
}

export function tagRulesText(styles: Styles, tag: string) {
  return rulesText(styles.tags.get(tag) ?? [], tag)
}

function rulesText(rules: StyleRule[], selector: string) {
  const isExact = ({ rule }: StyleRule) => rule.selectorText.split(/,\s*/).includes(selector)
  const sorted = [...rules.filter(isExact), ...rules.filter((rule) => !isExact(rule))]

  const blocks = sorted.slice(0, maxRules).map(({ rule, groups }) => {
    const declarations = [...rule.style.cssText.split(/;\s+/)].filter(Boolean).map((line) => `  ${line.replace(/;$/, '')};`)
    return [...groups, rule.selectorText].reduceRight<string[]>(
      (body, header, index) => [`${header} {`, ...(index === groups.length ? body : body.map((line) => `  ${line}`)), '}'],
      declarations
    ).join('\n')
  })
  if (sorted.length > maxRules) blocks.push(`/* ${sorted.length - maxRules} more */`)
  return blocks.join('\n\n')
}

// The selector of the rule the cursor is in, in the text of a stylesheet. null outside a rule.
export function selectorAt(css: string, offset: number) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (comment) => ' '.repeat(comment.length))
  const ends = /[{};]/
  const header = (brace: number) => {
    let start = brace
    while (start > 0 && !ends.test(text[start - 1])) start--
    return text.slice(start, brace).trim()
  }

  let next = offset
  while (next < text.length && !ends.test(text[next])) next++
  let brace = text[next] === '{' ? next : -1
  for (let i = offset - 1, depth = 0; brace < 0 && i >= 0; i--) {
    if (text[i] === '}') depth++
    else if (text[i] === '{' && depth-- === 0) brace = i
  }
  const selector = brace < 0 ? '' : header(brace)
  return selector && !selector.startsWith('@') ? selector : null
}

// The rules in the text of a stylesheet, with where their selector starts. The browser's own rules do not know that.
export function ruleHeaders(css: string) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (comment) => ' '.repeat(comment.length))
  return [...text.matchAll(/[^{};]+(?=\{)/g)]
    .map((match) => ({ selector: match[0].trim().replace(/\s+/g, ' '), offset: match.index + match[0].length - match[0].trimStart().length }))
    .filter(({ selector }) => selector && !selector.startsWith('@'))
}

// Without :hover, ::before and the like, to find the elements a selector is about in any state.
export function withoutStates(selector: string) {
  return selector.replace(/::?(?:before|after|hover|focus(?:-visible|-within)?|active|visited|placeholder|marker|selection|deep)\b/g, '').trim()
}
