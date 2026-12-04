// One loading indicator for the whole app: a thin bar at the top and a label in the status bar.
// Anything slow registers as a task; the bar shows the newest one, filled when its progress is known
// and moving when it is not. Tasks that finish within a moment never show, so quick ones do not flicker.

interface Task {
  label: string
  fraction: number | null
}

const bar = document.getElementById('progress')!
const fill = bar.querySelector<HTMLElement>('.fill')!
const label = document.getElementById('progress-label')!
const tasks = new Map<string, Task>()
const showAfter = 150

let counter = 0
let showTimer: number | undefined

export function beginProgress(text: string, fraction: number | null = null) {
  const id = `local-${++counter}`
  reportProgress(id, text, fraction)
  return id
}

export function reportProgress(id: string, text: string, fraction: number | null) {
  tasks.set(id, { label: text, fraction })
  render()
}

export function endProgress(id: string) {
  tasks.delete(id)
  render()
}

export async function withProgress<T>(text: string, work: () => Promise<T>): Promise<T> {
  const id = beginProgress(text)
  try {
    return await work()
  } finally {
    endProgress(id)
  }
}

function render() {
  const task = [...tasks.values()].at(-1)
  if (!task) {
    window.clearTimeout(showTimer)
    showTimer = undefined
    bar.classList.remove('visible')
    label.textContent = ''
    return
  }

  bar.classList.toggle('indeterminate', task.fraction === null)
  fill.style.width = task.fraction === null ? '' : `${Math.round(task.fraction * 100)}%`
  label.textContent = task.label

  if (!bar.classList.contains('visible') && showTimer === undefined)
    showTimer = window.setTimeout(() => {
      showTimer = undefined
      if (tasks.size) bar.classList.add('visible')
    }, showAfter)
}
