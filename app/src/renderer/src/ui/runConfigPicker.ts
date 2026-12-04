import { icons } from './icons'

// The run configuration dropdown: profiles (with a pencil to edit them), projects, and New profile at the bottom.

export interface RunConfig {
  value: string
  label: string
  group: 'Profiles' | 'Projects'
}

export interface RunConfigEvents {
  onChange: (value: string) => void
  onEdit: (value: string) => void
  onNew: () => void
}

export class RunConfigPicker {
  private configs: RunConfig[] = []
  private selected = ''
  private menu: HTMLElement | null = null

  constructor(
    private readonly button: HTMLButtonElement,
    private readonly events: RunConfigEvents
  ) {
    button.querySelector('.chevron')!.innerHTML = icons.chevronDown
    button.onclick = () => (this.menu ? this.close() : this.open())
    window.addEventListener('mousedown', (e) => {
      if (this.menu && !this.menu.contains(e.target as Node) && !button.contains(e.target as Node)) this.close()
    })
    window.addEventListener('keydown', (e) => {
      if (this.menu && e.key === 'Escape') this.close()
    })
    this.render()
  }

  get value() {
    return this.selected
  }

  get label() {
    return this.configs.find((c) => c.value === this.selected)?.label ?? ''
  }

  set(configs: RunConfig[], selected: string | null) {
    this.configs = configs
    this.selected = configs.some((c) => c.value === selected) ? selected! : (configs[0]?.value ?? '')
    this.render()
  }

  select(value: string) {
    if (!this.configs.some((c) => c.value === value)) return
    this.selected = value
    this.render()
    this.events.onChange(value)
  }

  set disabled(disabled: boolean) {
    this.button.disabled = disabled
  }

  private render() {
    this.button.querySelector('.label')!.textContent = this.label || 'No run configuration'
  }

  private open() {
    const menu = document.createElement('div')
    menu.className = 'run-config-menu'

    for (const group of ['Profiles', 'Projects'] as const) {
      const configs = this.configs.filter((c) => c.group === group)
      if (!configs.length) continue

      const header = document.createElement('div')
      header.className = 'group'
      header.textContent = group
      menu.append(header)

      for (const config of configs) {
        const row = document.createElement('div')
        row.className = `item${config.value === this.selected ? ' selected' : ''}`
        row.innerHTML = `<span class="label"></span>`
        row.querySelector('.label')!.textContent = config.label
        row.onclick = () => {
          this.close()
          this.select(config.value)
        }

        if (group === 'Profiles') {
          const edit = document.createElement('span')
          edit.className = 'edit'
          edit.title = 'Edit profile'
          edit.innerHTML = icons.pencil
          edit.onclick = (e) => {
            e.stopPropagation()
            this.close()
            this.events.onEdit(config.value)
          }
          row.append(edit)
        }
        menu.append(row)
      }
    }

    const separator = document.createElement('div')
    separator.className = 'separator'
    const create = document.createElement('div')
    create.className = 'item new'
    create.textContent = 'New profile...'
    create.onclick = () => {
      this.close()
      this.events.onNew()
    }
    menu.append(separator, create)

    const bounds = this.button.getBoundingClientRect()
    menu.style.top = `${bounds.bottom + 2}px`
    menu.style.left = `${bounds.left}px`
    menu.style.minWidth = `${bounds.width}px`
    document.body.append(menu)
    this.menu = menu
  }

  private close() {
    this.menu?.remove()
    this.menu = null
  }
}
