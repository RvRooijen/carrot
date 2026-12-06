import { openView } from '../pages'
import { rpc } from '../rpc'
import { watchProgress } from '../ui/progress'
import { setStatus } from '../ui/status'
import { viewsChanged } from './views'

// Create view runs in the background; its tab opens right away and shows what Claude is doing, or why it did not
// work. The server makes one view at a time: starting another cancels the one before.

export interface Making {
  type: string
  name: string
  // Where the class is, for Retry.
  path: string
  offset: number
  started: number
  activity: string
  error: string | null
}

const making = new Map<string, Making>()
const listeners = new Set<(type: string) => void>()

export function makingOf(type: string) {
  return making.get(type) ?? null
}

export function onMaking(listener: (type: string) => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function changed(type: string) {
  for (const listener of listeners) listener(type)
}

export async function makeView(path: string, offset: number, type: string, name: string) {
  const entry: Making = { type, name, path, offset, started: Date.now(), activity: `Making a view of ${name}`, error: null }
  making.set(type, entry)
  changed(type)
  await openView(type)

  const unwatch = watchProgress('view', (label) => {
    if (!label || making.get(type) !== entry) return
    entry.activity = label
    changed(type)
  })
  try {
    const result = await rpc('createView', { path, offset })
    if (making.get(type) !== entry) return
    if (result.success && result.view) {
      making.delete(type)
      setStatus(`View of ${name} made: what it traces is rewritten from the next run on`)
      viewsChanged()
    } else {
      entry.error = result.message ?? `No view of ${name}`
    }
  } catch (error) {
    if (making.get(type) === entry) entry.error = String(error)
  } finally {
    unwatch()
    changed(type)
  }
}

export function cancelMaking() {
  return rpc('cancelView', {})
}

export function retryMaking(type: string) {
  const entry = making.get(type)
  if (entry) void makeView(entry.path, entry.offset, entry.type, entry.name)
}

// The tab closed: a failed attempt is forgotten. One that is still going goes on, and its view is there next time.
export function forgetMaking(type: string) {
  if (making.get(type)?.error) making.delete(type)
}
