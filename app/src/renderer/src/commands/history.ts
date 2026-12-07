import { openDocument } from '../documents'
import { editor, onEditor, pathOf } from '../editor'
import { onWindow } from '../windows'

// Back and forward through where you have been (Ctrl+- and Ctrl+Shift+-, like Visual Studio and Rider).
// A place is remembered when you switch files or the cursor jumps more than a few lines; moving around
// within a few lines updates the current place instead.

interface Place {
  path: string
  line: number
  column: number
}

const nearby = 10
const maxPlaces = 100

const places: Place[] = []
let index = -1
let moving = false

export function initHistory() {
  onEditor((source) =>
    source.onDidChangeCursorPosition(() => {
      if (!moving && source === editor) remember()
    })
  )

  // The mouse's own back and forward buttons do the same. They come in as pointer events (Monaco swallows the
  // mouse events that would follow) and on Windows also as an app command; whichever comes first counts.
  onWindow((target) =>
    target.addEventListener(
      'pointerup',
      (e) => {
        if (e.button === 3 || e.button === 4) {
          e.preventDefault()
          sideButton(e.button === 3 ? 'back' : 'forward')
        }
      },
      true
    )
  )
  window.ide.onNavigate(sideButton)
}

let lastSideButton = 0

function sideButton(direction: 'back' | 'forward') {
  if (Date.now() - lastSideButton < 200) return
  lastSideButton = Date.now()
  if (direction === 'back') back()
  else forward()
}

export const back = () => go(-1)
export const forward = () => go(1)

function remember() {
  const model = editor.getModel()
  const position = editor.getPosition()
  const path = model && pathOf(model.uri)
  if (!path || !position) return

  const place = { path, line: position.lineNumber, column: position.column }
  const current = places[index]
  if (current && current.path === place.path && Math.abs(current.line - place.line) < nearby) {
    places[index] = place
    return
  }

  places.splice(index + 1)
  places.push(place)
  if (places.length > maxPlaces) places.shift()
  index = places.length - 1
}

async function go(step: number) {
  const target = places[index + step]
  if (!target) return

  index += step
  moving = true
  try {
    await openDocument(target.path, { line: target.line, column: target.column })
  } catch {
    // The file is gone; skip over it next time.
    places.splice(index, 1)
    index = Math.min(index, places.length - 1)
  } finally {
    moving = false
  }
}
