// The panel under the editor with one page per tool: Problems, Build and Run.

export type PanelTab = 'problems' | 'build' | 'run' | 'usages'

const panel = document.getElementById('bottom-panel')!
let current: PanelTab = 'problems'

for (const button of panel.querySelectorAll<HTMLButtonElement>('.panel-tabs button')) {
  button.onclick = () => toggle(button.dataset.tab as PanelTab)
}
render()

export function tabLabel(tab: PanelTab) {
  return panel.querySelector<HTMLElement>(`.panel-tabs button[data-tab="${tab}"]`)!
}

export function page(tab: PanelTab) {
  return panel.querySelector<HTMLElement>(`.panel-page[data-page="${tab}"]`)!
}

export function show(tab: PanelTab) {
  current = tab
  panel.classList.remove('collapsed')
  render()
}

// Clicking the tab that is already showing closes the panel, like Rider's tool windows.
export function toggle(tab: PanelTab) {
  if (current === tab && !panel.classList.contains('collapsed')) panel.classList.add('collapsed')
  else show(tab)
}

function render() {
  for (const button of panel.querySelectorAll<HTMLElement>('.panel-tabs button')) {
    button.classList.toggle('active', button.dataset.tab === current)
  }
  for (const element of panel.querySelectorAll<HTMLElement>('.panel-page')) {
    element.classList.toggle('active', element.dataset.page === current)
  }
}
