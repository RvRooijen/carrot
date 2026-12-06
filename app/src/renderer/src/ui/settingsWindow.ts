import { commands, formatStroke, isModifier, strokeOf, type Command } from '../commands/keybindings'
import { defaultTemplates, type Template } from '../commands/templates'
import {
  applySettings,
  defaultEditorSettings,
  saveSettings,
  settings,
  themeDefault,
  themeGroups,
  type EditorSettings,
  type Settings,
  type ThemeValueKind
} from '../settings'
import { icons } from './icons'
import { openModal } from './modal'

// Settings, from the main menu. Every change shows at once; OK keeps them, Cancel goes back to how it was.

type Page = 'editor' | 'appearance' | 'keymap' | 'templates'

const pages: { id: Page; label: string }[] = [
  { id: 'editor', label: 'Editor' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'keymap', label: 'Keymap' },
  { id: 'templates', label: 'Live templates' }
]

type EditorField = {
  key: keyof EditorSettings
  label: string
  hint?: string
} & ({ type: 'text' } | { type: 'number'; min: number; max: number } | { type: 'boolean' } | { type: 'select'; options: string[] })

const editorGroups: { title: string; fields: EditorField[] }[] = [
  {
    title: 'Font',
    fields: [
      { key: 'fontFamily', label: 'Font', type: 'text', hint: 'A list, like in CSS: the first one installed is used' },
      { key: 'fontSize', label: 'Size', type: 'number', min: 6, max: 72 },
      { key: 'lineHeight', label: 'Line height', type: 'number', min: 0, max: 100, hint: '0 follows the font size' },
      { key: 'fontLigatures', label: 'Ligatures', type: 'boolean' }
    ]
  },
  {
    title: 'Indentation',
    fields: [
      { key: 'tabSize', label: 'Tab size', type: 'number', min: 1, max: 16 },
      { key: 'insertSpaces', label: 'Indent with spaces', type: 'boolean' },
      { key: 'detectIndentation', label: 'Follow the file', type: 'boolean', hint: 'What a file already uses wins over the two above' }
    ]
  },
  {
    title: 'Display',
    fields: [
      { key: 'lineNumbers', label: 'Line numbers', type: 'select', options: ['on', 'off', 'relative'] },
      { key: 'wordWrap', label: 'Word wrap', type: 'select', options: ['off', 'on'] },
      { key: 'renderWhitespace', label: 'Whitespace', type: 'select', options: ['none', 'boundary', 'selection', 'trailing', 'all'] },
      { key: 'renderLineHighlight', label: 'Current line', type: 'select', options: ['none', 'gutter', 'line', 'all'] },
      { key: 'minimap', label: 'Minimap', type: 'boolean' },
      { key: 'stickyScroll', label: 'Sticky scroll', type: 'boolean', hint: 'The class and method you are in stay at the top' },
      { key: 'bracketPairColorization', label: 'Colored brackets', type: 'boolean' },
      { key: 'smoothScrolling', label: 'Smooth scrolling', type: 'boolean' }
    ]
  },
  {
    title: 'Cursor',
    fields: [
      { key: 'cursorStyle', label: 'Style', type: 'select', options: ['line', 'block', 'underline'] },
      { key: 'cursorBlinking', label: 'Blinking', type: 'select', options: ['blink', 'smooth', 'phase', 'expand', 'solid'] }
    ]
  }
]

let open = false

export function showSettings() {
  if (open) return
  open = true

  const original = settings()
  const draft: Settings = structuredClone(original)
  let page: Page = 'editor'

  const modal = openModal({
    title: 'Settings',
    className: 'settings',
    onCancel: () => close(false),
    body: `
      <div class="settings-layout">
        <nav class="settings-nav">
          ${pages.map((p) => `<button type="button" data-page="${p.id}">${p.label}</button>`).join('')}
        </nav>
        <div class="settings-page"></div>
      </div>
      <div class="buttons">
        <button type="button" class="reset-page">Reset page to defaults</button>
        <span class="spacer"></span>
        <button type="button" class="primary ok">OK</button>
        <button type="button" class="cancel">Cancel</button>
      </div>`
  })

  const root = modal.element
  const content = root.querySelector<HTMLElement>('.settings-page')!
  const navButtons = [...root.querySelectorAll<HTMLButtonElement>('.settings-nav button')]

  function close(keep: boolean) {
    if (keep) saveSettings(draft)
    else applySettings(original)
    modal.close()
    open = false
  }

  function changed() {
    applySettings(draft)
  }

  function show(next: Page) {
    page = next
    for (const button of navButtons) button.classList.toggle('current', button.dataset.page === page)
    const scroll = content.scrollTop
    content.replaceChildren()
    if (page === 'editor') renderEditor(content, draft, changed, () => show(page))
    if (page === 'appearance') renderAppearance(content, draft, changed, () => show(page))
    if (page === 'keymap') renderKeymap(content, draft, changed)
    if (page === 'templates') renderTemplates(content, draft, changed)
    content.scrollTop = scroll
  }

  for (const button of navButtons) button.onclick = () => show(button.dataset.page as Page)
  root.querySelector<HTMLButtonElement>('.ok')!.onclick = () => close(true)
  root.querySelector<HTMLButtonElement>('.cancel')!.onclick = () => close(false)
  root.querySelector<HTMLButtonElement>('.reset-page')!.onclick = () => {
    if (page === 'editor') draft.editor = { ...defaultEditorSettings }
    if (page === 'appearance') draft.theme = {}
    if (page === 'keymap') draft.keybindings = {}
    if (page === 'templates') draft.templates = null
    changed()
    show(page)
  }

  show('editor')
  navButtons[0].focus()
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) {
  const e = document.createElement(tag)
  if (className) e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

function group(parent: HTMLElement, title: string) {
  const section = element('section', 'settings-group')
  section.append(element('div', 'section-title', title))
  parent.append(section)
  return section
}

// A row with a label, the control, and a button back to the default that shows when it is changed.
function settingRow(parent: HTMLElement, label: string, control: HTMLElement, modified: boolean, reset: () => void, hint?: string) {
  const row = element('div', 'setting')
  row.classList.toggle('modified', modified)
  const name = element('div', 'setting-label', label)
  if (hint) name.append(element('div', 'setting-hint', hint))
  const resetButton = element('button', 'setting-reset icon-button')
  resetButton.type = 'button'
  resetButton.title = 'Back to the default'
  resetButton.innerHTML = icons.reset
  resetButton.onclick = reset
  row.append(name, control, resetButton)
  parent.append(row)
  return row
}

function renderEditor(parent: HTMLElement, draft: Settings, changed: () => void, rerender: () => void) {
  for (const { title, fields } of editorGroups) {
    const section = group(parent, title)
    for (const field of fields) {
      const value = draft.editor[field.key]
      const set = (next: unknown) => {
        ;(draft.editor as unknown as Record<string, unknown>)[field.key] = next
        row.classList.toggle('modified', next !== defaultEditorSettings[field.key])
        changed()
      }

      let control: HTMLElement
      if (field.type === 'boolean') {
        const input = element('input', 'toggle')
        input.type = 'checkbox'
        input.checked = value as boolean
        input.onchange = () => set(input.checked)
        control = input
      } else if (field.type === 'select') {
        const select = element('select')
        for (const option of field.options) select.append(new Option(option, option))
        select.value = value as string
        select.onchange = () => set(select.value)
        control = select
      } else if (field.type === 'number') {
        const input = element('input', 'number')
        input.type = 'number'
        input.min = String(field.min)
        input.max = String(field.max)
        input.value = String(value)
        input.oninput = () => {
          const n = Number(input.value)
          const valid = input.value !== '' && Number.isFinite(n) && n >= field.min && n <= field.max
          input.classList.toggle('invalid', !valid)
          if (valid) set(n)
        }
        control = input
      } else {
        const input = element('input')
        input.spellcheck = false
        input.value = value as string
        input.oninput = () => set(input.value)
        control = input
      }

      const row = settingRow(section, field.label, control, value !== defaultEditorSettings[field.key], () => {
        set(defaultEditorSettings[field.key])
        rerender()
      }, field.hint)
    }
  }
}

function renderAppearance(parent: HTMLElement, draft: Settings, changed: () => void, rerender: () => void) {
  for (const { title, variables } of themeGroups) {
    const section = group(parent, title)
    for (const variable of variables) {
      const set = (value: string) => {
        if (!value || value === themeDefault(variable.name)) delete draft.theme[variable.name]
        else draft.theme[variable.name] = value
        row.classList.toggle('modified', variable.name in draft.theme)
        changed()
      }
      const control = themeControl(variable.kind, draft.theme[variable.name] ?? themeDefault(variable.name), set)
      const row = settingRow(section, variable.label, control, variable.name in draft.theme, () => {
        set('')
        rerender()
      })
    }
  }
}

function themeControl(kind: ThemeValueKind, value: string, set: (value: string) => void): HTMLElement {
  if (kind === 'px') {
    const input = element('input', 'number')
    input.type = 'number'
    input.min = '4'
    input.max = '40'
    input.value = String(parseInt(value))
    input.oninput = () => {
      const n = Number(input.value)
      const valid = input.value !== '' && n >= 4 && n <= 40
      input.classList.toggle('invalid', !valid)
      if (valid) set(`${n}px`)
    }
    return input
  }

  if (kind === 'font') {
    const input = element('input')
    input.spellcheck = false
    input.value = value
    input.oninput = () => set(input.value.trim())
    return input
  }

  // A swatch for the picker and the value as text, which can also have an alpha: #rrggbbaa.
  const wrapper = element('div', 'color-field')
  const picker = element('input')
  picker.type = 'color'
  const text = element('input')
  text.spellcheck = false
  const sync = (value: string) => {
    const hex = longHex(value)
    picker.value = hex ? hex.slice(0, 7) : '#000000'
    wrapper.style.setProperty('--swatch', value)
  }
  text.value = value
  sync(value)
  picker.oninput = () => {
    // Keeps the alpha the text had.
    const alpha = longHex(text.value)?.slice(7) ?? ''
    text.value = picker.value + alpha
    text.classList.remove('invalid')
    sync(text.value)
    set(text.value)
  }
  text.oninput = () => {
    const valid = longHex(text.value.trim()) !== null
    text.classList.toggle('invalid', !valid)
    if (!valid) return
    sync(text.value.trim())
    set(text.value.trim())
  }
  wrapper.append(picker, text)
  return wrapper
}

// #rgb, #rgba, #rrggbb and #rrggbbaa as #rrggbb(aa); null for anything else.
function longHex(value: string) {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])([0-9a-f])?$/i.exec(value)
  if (short) return '#' + short.slice(1).filter(Boolean).map((c) => c + c).join('').toLowerCase()
  return /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value) ? value.toLowerCase() : null
}

function renderKeymap(parent: HTMLElement, draft: Settings, changed: () => void) {
  const filter = element('input', 'settings-filter')
  filter.placeholder = 'Filter by name or key'
  filter.spellcheck = false
  const list = element('div', 'keymap')
  parent.append(filter, list)

  const keysFor = (command: Command) => draft.keybindings[command.id] ?? command.keys

  const render = () => {
    const query = filter.value.trim().toLowerCase()
    // Which commands use each key, to show the ones that clash.
    const users = new Map<string, Command[]>()
    for (const command of commands) {
      for (const keys of keysFor(command)) users.set(keys, [...(users.get(keys) ?? []), command])
    }

    list.replaceChildren()
    for (const scope of ['editor', 'global'] as const) {
      const shown = commands.filter(
        (c) => c.scope === scope && (!query || c.label.toLowerCase().includes(query) || keysFor(c).some((k) => k.toLowerCase().includes(query)))
      )
      if (shown.length === 0) continue
      const section = group(list, scope === 'editor' ? 'In the editor' : 'Everywhere')

      for (const command of shown) {
        const keys = keysFor(command)
        const set = (next: string[]) => {
          if (next.length === command.keys.length && next.every((k, i) => k === command.keys[i])) delete draft.keybindings[command.id]
          else draft.keybindings[command.id] = next
          changed()
          render()
        }

        const chips = element('div', 'key-chips')
        for (const key of keys) {
          const chip = element('span', 'key-chip')
          const clash = users.get(key)!.filter((c) => c !== command)
          if (clash.length) {
            chip.classList.add('clash')
            chip.title = `Also ${clash.map((c) => c.label).join(', ')}`
          }
          chip.append(element('span', 'key-text', key))
          const remove = element('button', 'key-remove icon-button')
          remove.type = 'button'
          remove.title = 'Remove'
          remove.innerHTML = icons.close
          remove.onclick = () => set(keys.filter((k) => k !== key))
          chip.append(remove)
          chips.append(chip)
        }
        const add = element('button', 'key-add', '+ Add')
        add.type = 'button'
        add.onclick = () => recordKeys(add, (recorded) => recorded && !keys.includes(recorded) ? set([...keys, recorded]) : render())
        chips.append(add)

        settingRow(section, command.label, chips, command.id in draft.keybindings, () => set(command.keys))
      }
    }
  }

  filter.oninput = render
  render()
}

// Turns the button into a field that takes the next key, or two for a chord: a second key within a second.
function recordKeys(button: HTMLElement, done: (keys: string | null) => void) {
  const input = element('input', 'key-recorder')
  input.readOnly = true
  input.placeholder = 'Press keys'
  button.replaceWith(input)
  input.focus()

  const strokes: string[] = []
  let timer = 0
  let finished = false
  const finish = () => {
    if (finished) return
    finished = true
    window.clearTimeout(timer)
    done(strokes.length ? strokes.join(' ') : null)
  }

  input.addEventListener('keydown', (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (isModifier(e.code)) return
    // Escape on its own, before any key, cancels.
    if (strokes.length === 0 && e.code === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      finish()
      return
    }
    const stroke = formatStroke(strokeOf(e))
    if (!stroke) return
    strokes.push(stroke)
    input.value = strokes.join(' ') + (strokes.length === 1 ? ' …' : '')
    window.clearTimeout(timer)
    if (strokes.length === 2) finish()
    else timer = window.setTimeout(finish, 1000)
  })
  input.addEventListener('blur', finish)
}

function renderTemplates(parent: HTMLElement, draft: Settings, changed: () => void) {
  const layout = element('div', 'templates-layout')
  const list = element('div', 'template-list')
  const detail = element('div', 'template-detail')
  const listButtons = element('div', 'template-list-buttons')
  const add = element('button', undefined, 'Add')
  const remove = element('button', undefined, 'Remove')
  add.type = remove.type = 'button'
  listButtons.append(add, remove)
  const listColumn = element('div', 'template-list-column')
  listColumn.append(list, listButtons)
  layout.append(listColumn, detail)
  parent.append(layout)

  const templates = () => draft.templates ?? defaultTemplates
  // The first change makes a copy of the built-in ones to change.
  const editable = () => (draft.templates ??= structuredClone(defaultTemplates))
  let selected = 0

  const renderList = () => {
    list.replaceChildren()
    templates().forEach((template, i) => {
      const item = element('div', 'template-item')
      item.classList.toggle('current', i === selected)
      item.append(element('span', 'template-key', template.key || '(no key)'), element('span', 'template-description', template.description))
      item.onclick = () => {
        selected = i
        renderList()
        renderDetail()
      }
      list.append(item)
    })
    remove.disabled = templates().length === 0
  }

  const renderDetail = () => {
    detail.replaceChildren()
    const template = templates()[selected]
    if (!template) return

    const update = (change: Partial<Template>) => {
      Object.assign(editable()[selected], change)
      changed()
      renderList()
    }

    const key = element('input')
    key.spellcheck = false
    key.value = template.key
    key.oninput = () => update({ key: key.value.trim() })

    const description = element('input')
    description.value = template.description
    description.oninput = () => update({ description: description.value })

    const context = element('select')
    context.append(new Option('Between members', 'member'), new Option('Among statements', 'statement'))
    context.value = template.context
    context.onchange = () => update({ context: context.value as Template['context'] })

    const body = element('textarea', 'template-body')
    body.spellcheck = false
    body.value = template.body
    body.oninput = () => update({ body: body.value })
    // Tab types a tab, as in the code it becomes.
    body.onkeydown = (e) => {
      if (e.key !== 'Tab' || e.shiftKey) return
      e.preventDefault()
      body.setRangeText('\t', body.selectionStart, body.selectionEnd, 'end')
      update({ body: body.value })
    }

    const field = (label: string, control: HTMLElement) => {
      const row = element('label', 'template-field')
      row.append(element('span', undefined, label), control)
      detail.append(row)
    }
    field('Abbreviation', key)
    field('Description', description)
    field('Where', context)
    field('Body', body)
    detail.append(element('div', 'setting-hint', '${1:name} fields, Tab goes from one to the next; $0 is where the cursor ends; $TYPE$ is the type the cursor is in.'))
  }

  add.onclick = () => {
    editable().push({ key: 'new', description: '', context: 'statement', body: '$0' })
    selected = templates().length - 1
    changed()
    renderList()
    renderDetail()
    detail.querySelector('input')?.select()
  }
  remove.onclick = () => {
    editable().splice(selected, 1)
    selected = Math.max(0, Math.min(selected, templates().length - 1))
    changed()
    renderList()
    renderDetail()
  }

  renderList()
  renderDetail()
}
