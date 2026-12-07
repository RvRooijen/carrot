import { currentPath, flushSync } from './documents'
import { currentOffset, onEditor } from './editor'
import { rpc } from './rpc'
import { setStatus } from './ui/status'

// The status bar shows the symbol under the cursor.
let timer: number | undefined

onEditor((editor) =>
  editor.onDidChangeCursorPosition(() => {
    window.clearTimeout(timer)
    timer = window.setTimeout(show, 150)
  })
)

async function show() {
  const path = currentPath()
  const offset = currentOffset()
  if (!path || offset === null) return

  await flushSync()
  const symbol = await rpc('getSymbolAt', { path, offset })
  setStatus(symbol ? `${symbol.kind}  ${symbol.display}` : '')
}
