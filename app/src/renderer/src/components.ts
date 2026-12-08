import { codeLists } from './codeLists'
import { componentTag, filledAttribute } from './markup'
import { componentAttribute, razorToHtml, slotAttribute, startAttribute, type RazorOptions } from './razorHtml'
import type { RazorComponent, Stylesheet } from '../../shared/protocol'

// A Razor file as a page with the project's own components filled in: each one's markup in the place of its tag, what is
// between its tags where it has @ChildContent, and its parameters where it shows them.

export interface RazorPage {
  source: Document
  // data-ide-start of an element from a component is "number:offset", with the number of the file in here. The page
  // itself is 0, and its elements have just the offset.
  files: { path: string; text: string }[]
  // The .razor.css of the components on it.
  sheets: Stylesheet[]
}

// How often a component can be inside itself, like a node of a tree.
const maxNesting = 3

// html: from razorToHtml, with componentsAsTemplates. body: the page for the @Body of a layout.
export function fillComponents(
  path: string,
  text: string,
  html: string,
  components: Map<string, RazorComponent>,
  body: RazorComponent | null,
  branchesOf: (path: string) => RazorOptions['branches']
): RazorPage {
  // Without a body tag the parser puts a <template> at the start in the head.
  const source = new DOMParser().parseFromString(/<body\b/i.test(html) ? html : `<body>${html}`, 'text/html')
  const files = [{ path, text }]
  const sheets: Stylesheet[] = []

  // stack: the components it is in the markup of.
  function fill(root: ParentNode, stack: RazorComponent[]) {
    for (const usage of root.querySelectorAll<HTMLTemplateElement>(`template[${componentAttribute}]`)) {
      const name = usage.getAttribute(componentAttribute)!
      const element = source.createElement(componentTag)
      element.setAttribute(componentAttribute, name)
      element.setAttribute(startAttribute, usage.getAttribute(startAttribute)!)

      const component = components.get(name.split('.').pop()!)
      if (component && stack.filter((outer) => outer === component).length < maxNesting) {
        element.setAttribute(filledAttribute, '')
        element.append(contentOf(component, usage, stack))
      } else {
        fill(usage.content, stack)
        element.append(usage.content)
      }
      usage.replaceWith(element)
    }
  }

  function contentOf(component: RazorComponent, usage: HTMLTemplateElement, stack: RazorComponent[]) {
    let number = files.findIndex((file) => file.path === component.path)
    if (number < 0) {
      number = files.push(component) - 1
      if (component.styles !== null) sheets.push({ path: `${component.path}.css`, text: component.styles })
    }

    // Content for a parameter other than ChildContent is in a tag with its name.
    const named = new Map<string, HTMLTemplateElement>()
    for (const child of usage.content.children) {
      const name = child.getAttribute(componentAttribute)
      if (name && child instanceof HTMLTemplateElement && isShownBy(component, name)) named.set(name, child)
    }
    const given = new Map<string, DocumentFragment>()
    for (const [name, child] of named) {
      child.remove()
      given.set(name, child.content)
    }
    if (!given.has('ChildContent')) given.set('ChildContent', usage.content)
    // That is markup of the file the tag is in, not of the component.
    for (const content of given.values()) fill(content, stack)

    const code = component.code ? `${component.text}\n${component.code}` : component.text
    const html = razorToHtml(component.text, {
      prefix: number === 0 ? '' : `${number}:`,
      branches: branchesOf(component.path),
      componentsAsTemplates: true,
      parameter: codeValues(code, (name) => usage.getAttribute(name)),
      isSlot: (name) => given.has(name),
      list: codeLists(code)
    })
    // In a template a component can start with a tr or li.
    const content = new DOMParser().parseFromString(`<template>${html}</template>`, 'text/html').querySelector('template')!.content
    fill(content, [...stack, component])
    for (const slot of content.querySelectorAll(`template[${slotAttribute}]`)) {
      slot.replaceWith(given.get(slot.getAttribute(slotAttribute)!)!.cloneNode(true))
    }
    return content
  }

  fill(source, [])
  for (const slot of source.querySelectorAll(`template[${slotAttribute}="Body"]`)) {
    slot.replaceWith(body ? contentOf(body, source.createElement('template'), []) : 'Body')
  }
  return { source, files, sheets }
}

export function isLayout(text: string) {
  return /^\s*@inherits\s+[\w.]*Layout/m.test(text)
}

export function isRoutedPage(text: string) {
  return /^\s*@page\b/m.test(text)
}

// The page to show in a layout: the preferred one when it has that layout, or else the first that does.
export function pageInLayout(layoutPath: string, components: Map<string, RazorComponent>, preferred: string | null) {
  const typeName = (name?: string) => name?.split('.').pop()
  const all = [...components.values()]
  const layout = layoutPath.split(/[\\/]/).pop()!.replace(/\.razor$/i, '')
  // On the router, for pages without a @layout of their own.
  const usual = all.map(({ text }) => typeName(/\bDefaultLayout\s*=\s*"@?\(?typeof\(([\w.]+)\)/.exec(text)?.[1])).find(Boolean) ?? layout

  const pages = all.filter(({ text }) => isRoutedPage(text) && (typeName(/^\s*@layout\s+([\w.]+)/m.exec(text)?.[1]) ?? usual) === layout)
  return pages.find(({ path }) => path.toLowerCase() === preferred?.toLowerCase()) ?? pages[0] ?? null
}

// A string or number in C#, with the value in one of three groups.
const literal = /(?:"""([\s\S]*?)"""|"((?:[^"\\]|\\.)*)"|(-?\d+(?:\.\d+)?|true|false)\b)/.source

// What a name in a component is, as far as that can be read from its @code and code-behind: the parameter that was given, its default,
// or a property that picks a text by a parameter, as components with icons have:
//   string Paths => Name switch { "plus" => "<path />", ... }
function codeValues(text: string, given: (name: string) => string | null) {
  const valueIn = (match: RegExpExecArray | null) => (match && (match[1] ?? match[2]?.replace(/\\(.)/g, '$1') ?? match[3])) ?? null

  const value = (name: string): string | null => {
    if (!/^\w+$/.test(name)) return null
    const own = given(name)
    if (own !== null) return own

    const initial = valueIn(new RegExp(String.raw`\b${name}\s*\{\s*get;[^}]*\}\s*=\s*${literal}\s*;`).exec(text))
    if (initial !== null) return initial

    const choice = new RegExp(String.raw`\b${name}\s*=>\s*(\w+)\s+switch\s*\{`).exec(text)
    const on = choice && choice[1] !== name ? value(choice[1]) : null
    if (!choice || on === null) return null
    const label = on.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
    return valueIn(new RegExp(String.raw`"${label}"\s*=>\s*${literal}`).exec(text.slice(choice.index)))
  }
  return value
}

function isShownBy(component: RazorComponent, parameter: string) {
  return new RegExp(`@${parameter.replace(/\W/g, '\\$&')}\\b`).test(component.text)
}
