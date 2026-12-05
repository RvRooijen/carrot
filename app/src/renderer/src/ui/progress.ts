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
  // A task that shows itself somewhere (the thought line) does not show at the bottom as well.
  const watcher = watchers.get(id)
  if (watcher) return watcher(text)
  tasks.set(id, { label: text, fraction })
  render()
}

export function endProgress(id: string) {
  tasks.delete(id)
  render()
  watchers.get(id)?.(null)
}

// Something that shows one task's progress itself as well (the thought line of a background integration).
// The listener gets each label, then null when the task ends.
const watchers = new Map<string, (label: string | null) => void>()

export function watchProgress(id: string, listener: (label: string | null) => void) {
  watchers.set(id, listener)
  return () => {
    if (watchers.get(id) === listener) watchers.delete(id)
  }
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
