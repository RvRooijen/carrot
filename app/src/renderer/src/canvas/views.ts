import { openDocument } from '../documents'
import { rpc } from '../rpc'
import { setStatus } from '../ui/status'
import type { ViewInfo, ViewManifest } from '../../../shared/protocol'
import { methodsOfRun } from './router'

// What the canvas and a view tab do with a view the same way.

const listeners = new Set<() => void>()

export function onViewsChanged(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// Something changed views on disk (made, updated, deleted, renamed along with code).
export function viewsChanged() {
  for (const listener of listeners) listener()
}

export async function reveal(type: string, member: string | null | undefined, find: string | null | undefined) {
  const place = await rpc('reveal', { type, member: member ?? null, find: find ?? null })
  if (!place.path) {
    setStatus(`${type}${member ? `.${member}` : ''} is not in the code`)
    return
  }
  await openDocument(place.path, place.offset)
}

export async function updateView(view: ViewInfo) {
  setStatus(`Updating the view of ${view.name}...`)
  const result = await rpc('updateView', { type: view.type })
  setStatus(result.success ? `View of ${view.name} updated` : (result.message ?? 'Update failed'))
  if (result.success) viewsChanged()
}

export async function deleteView(view: ViewInfo) {
  if (!confirm(`Delete the view of ${view.name}?`)) return
  await rpc('deleteView', { type: view.type })
  viewsChanged()
}

// A view loaded: what it asked for is saved, and its info comes back with what is missing now.
export async function saveManifest(view: ViewInfo, manifest: ViewManifest): Promise<ViewInfo> {
  const info = await rpc('saveViewManifest', manifest)
  return { ...view, missing: info.missing, recorded: true }
}

// What the code lost since the view was made, and the methods it traces that this run does not: those are
// rewritten from the next run on.
export function viewNotes(view: ViewInfo, manifest: ViewManifest | null) {
  const notes: string[] = []
  if (view.missing.length) notes.push(`outdated: ${view.missing.length} gone from the code`)
  const run = methodsOfRun()
  if (manifest && run.length) {
    const untraced = manifest.traces.filter(
      (t) => !run.some((m) => m.emit && m.member === t.member && m.type.replace(/\+/g, '.') === t.type.replace(/\+/g, '.'))
    )
    if (untraced.length) notes.push(`run again to trace ${untraced.length} method${untraced.length === 1 ? '' : 's'}`)
  }
  return notes.join(' · ')
}
