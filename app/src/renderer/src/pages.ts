import { canvasPage } from './canvas/canvas'
import { viewPage } from './canvas/viewPage'
import { lastFile, openDocument, openPage } from './documents'
import { activeTab, closeTab } from './ui/tabs'

// The tabs that are not files. Their ids are kept with the open tabs, so they come back with the workspace.

const CanvasId = 'ide:canvas'
const ViewPrefix = 'ide:view:'

export const isPage = (id: string) => id.startsWith('ide:')

export async function openPageById(id: string) {
  if (id === CanvasId) await openPage(id, canvasPage)
  else if (id.startsWith(ViewPrefix)) await openView(id.slice(ViewPrefix.length))
}

export async function openView(type: string) {
  const id = ViewPrefix + type
  await openPage(id, () => viewPage(type, () => closeTab(id)))
}

// Alt+5: to the canvas, and from there back to the file you were in.
export async function toggleCanvas() {
  if (activeTab() !== CanvasId) await openPage(CanvasId, canvasPage)
  else if (lastFile()) await openDocument(lastFile()!)
}
