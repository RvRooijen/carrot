import type { Template } from './commands/templates'

// What Settings changes, kept by the main process in settings.json. Only what differs from the defaults is stored,
// so a changed default reaches everyone who left it alone.

export interface EditorSettings {
  fontFamily: string
  fontSize: number
  // 0: from the font size.
  lineHeight: number
  fontLigatures: boolean
  tabSize: number
  insertSpaces: boolean
  // Tab size and spaces from what a file already uses, where it is clear.
  detectIndentation: boolean
  wordWrap: 'off' | 'on'
  lineNumbers: 'on' | 'off' | 'relative'
  minimap: boolean
  renderWhitespace: 'none' | 'boundary' | 'selection' | 'trailing' | 'all'
  renderLineHighlight: 'none' | 'gutter' | 'line' | 'all'
  cursorStyle: 'line' | 'block' | 'underline'
  cursorBlinking: 'blink' | 'smooth' | 'phase' | 'expand' | 'solid'
  bracketPairColorization: boolean
  stickyScroll: boolean
  smoothScrolling: boolean
}

export interface Settings {
  editor: EditorSettings
  // CSS variables of the theme (:root in style.css) with another value than there.
  theme: Record<string, string>
  // Per command id, the keys that replace its defaults; an empty list leaves it without.
  keybindings: Record<string, string[]>
  // null: the built-in ones.
  templates: Template[] | null
}

export const defaultEditorSettings: EditorSettings = {
  fontFamily: 'JetBrains Mono, Consolas, monospace',
  fontSize: 14,
  lineHeight: 0,
  fontLigatures: false,
  tabSize: 4,
  insertSpaces: true,
  detectIndentation: true,
  wordWrap: 'off',
  lineNumbers: 'on',
  minimap: false,
  renderWhitespace: 'selection',
  renderLineHighlight: 'line',
  cursorStyle: 'line',
  cursorBlinking: 'blink',
  bracketPairColorization: true,
  stickyScroll: true,
  smoothScrolling: false
}

export type ThemeValueKind = 'color' | 'px' | 'font'

export interface ThemeGroup {
  title: string
  variables: { name: string; label: string; kind: ThemeValueKind }[]
}

export const themeGroups: ThemeGroup[] = [
  {
    title: 'Interface',
    variables: [
      { name: '--ui-font-family', label: 'Font', kind: 'font' },
      { name: '--ui-font-size', label: 'Font size', kind: 'px' },
      { name: '--text', label: 'Text', kind: 'color' },
      { name: '--text-bright', label: 'Text, emphasized', kind: 'color' },
      { name: '--text-muted', label: 'Text, muted', kind: 'color' },
      { name: '--accent', label: 'Accent', kind: 'color' },
      { name: '--surface-background', label: 'Toolbar and windows', kind: 'color' },
      { name: '--panel-background', label: 'Panels and tabs', kind: 'color' },
      { name: '--hover-background', label: 'Hover', kind: 'color' },
      { name: '--selected-background', label: 'Selected item', kind: 'color' },
      { name: '--button-background', label: 'Buttons', kind: 'color' },
      { name: '--border', label: 'Borders', kind: 'color' },
      { name: '--border-strong', label: 'Borders, controls', kind: 'color' }
    ]
  },
  {
    title: 'Status',
    variables: [
      { name: '--error', label: 'Error', kind: 'color' },
      { name: '--warning', label: 'Warning', kind: 'color' },
      { name: '--success', label: 'Success', kind: 'color' },
      { name: '--info', label: 'Info and links', kind: 'color' }
    ]
  },
  {
    title: 'Editor',
    variables: [
      { name: '--editor-background', label: 'Background', kind: 'color' },
      { name: '--editor-foreground', label: 'Text', kind: 'color' },
      { name: '--editor-selection', label: 'Selection', kind: 'color' },
      { name: '--editor-line-highlight', label: 'Current line', kind: 'color' },
      { name: '--editor-line-numbers', label: 'Line numbers', kind: 'color' }
    ]
  },
  {
    title: 'Syntax',
    variables: [
      { name: '--syntax-keyword', label: 'Keywords', kind: 'color' },
      { name: '--syntax-string', label: 'Strings', kind: 'color' },
      { name: '--syntax-number', label: 'Numbers', kind: 'color' },
      { name: '--syntax-comment', label: 'Comments', kind: 'color' },
      { name: '--syntax-type', label: 'Classes and structs', kind: 'color' },
      { name: '--syntax-interface', label: 'Interfaces', kind: 'color' },
      { name: '--syntax-method', label: 'Methods', kind: 'color' },
      { name: '--syntax-member', label: 'Fields and properties', kind: 'color' },
      { name: '--syntax-parameter', label: 'Parameters', kind: 'color' },
      { name: '--syntax-local', label: 'Locals', kind: 'color' }
    ]
  },
  {
    title: 'Scrollbars',
    variables: [
      { name: '--scrollbar-size', label: 'Size', kind: 'px' },
      { name: '--scrollbar-track', label: 'Track', kind: 'color' },
      { name: '--scrollbar-thumb', label: 'Handle', kind: 'color' },
      { name: '--scrollbar-thumb-hover', label: 'Handle, hovered', kind: 'color' },
      { name: '--scrollbar-thumb-active', label: 'Handle, dragged', kind: 'color' }
    ]
  }
]

// Read before any override goes on the root element.
const rootStyle = getComputedStyle(document.documentElement)
const themeDefaults = new Map(
  themeGroups.flatMap((g) => g.variables).map((v) => [v.name, rootStyle.getPropertyValue(v.name).trim()] as const)
)

export function themeDefault(name: string) {
  return themeDefaults.get(name) ?? ''
}

export function themeValue(name: string) {
  return current.theme[name] ?? themeDefault(name)
}

let current = load()
applyTheme(current.theme)

const listeners: ((settings: Settings) => void)[] = []

export function settings() {
  return current
}

export function onSettingsChanged(listener: (settings: Settings) => void) {
  listeners.push(listener)
}

// Without saving: Settings shows each change while it is open, and goes back on Cancel.
export function applySettings(next: Settings) {
  current = next
  applyTheme(next.theme)
  for (const listener of listeners) listener(next)
}

export function saveSettings(next: Settings) {
  applySettings(next)
  const editor = Object.fromEntries(
    Object.entries(next.editor).filter(([key, value]) => defaultEditorSettings[key as keyof EditorSettings] !== value)
  )
  return window.ide.writePreferences({ ...next, editor })
}

function load(): Settings {
  const stored = (window.ide.readPreferences() ?? {}) as Partial<Settings>
  return {
    editor: { ...defaultEditorSettings, ...stored.editor },
    theme: stored.theme ?? {},
    keybindings: stored.keybindings ?? {},
    templates: stored.templates ?? null
  }
}

function applyTheme(theme: Record<string, string>) {
  const root = document.documentElement.style
  for (const name of themeDefaults.keys()) {
    if (theme[name]) root.setProperty(name, theme[name])
    else root.removeProperty(name)
  }
}
