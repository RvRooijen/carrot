// Dragging the border between the explorer and the editor, above the bottom panel, and between the parts of a tab like
// Git. Sizes are remembered.

interface Splitter {
  handle: HTMLElement
  target: HTMLElement
  // The size grows when dragging this way: right for the explorer, up for the panel.
  axis: 'x' | 'y'
  direction: 1 | -1
  min: number
  max: () => number
  key: string
  // Others that get the same size, like the same column in another view.
  alike?: HTMLElement[]
}

// For a border in a page that is made later.
export function addSplitter(splitter: Splitter) {
  setUp(splitter)
}

export function initSplitters() {
  const editorArea = document.getElementById('editor-area')!
  const splitters: Splitter[] = [
    {
      handle: document.getElementById('sidebar-splitter')!,
      target: document.getElementById('sidebar')!,
      axis: 'x',
      direction: 1,
      min: 140,
      max: () => window.innerWidth * 0.6,
      key: 'size:sidebar'
    },
    {
      handle: document.getElementById('panel-splitter')!,
      target: document.getElementById('bottom-panel')!,
      axis: 'y',
      direction: -1,
      min: 80,
      max: () => editorArea.clientHeight - 120,
      key: 'size:panel'
    }
  ]

  for (const splitter of splitters) setUp(splitter)
}

function setUp({ handle, target, axis, direction, min, max, key, alike = [] }: Splitter) {
  const property = axis === 'x' ? 'width' : 'height'
  const saved = Number(localStorage.getItem(key))
  const resize = (size: number) => {
    for (const each of [target, ...alike]) each.style[property] = `${size}px`
  }
  if (saved) resize(saved)

  handle.onpointerdown = (down) => {
    down.preventDefault()
    handle.setPointerCapture(down.pointerId)
    handle.classList.add('dragging')
    // The window the page is in, which can be one of its own.
    const body = handle.ownerDocument.body
    body.classList.add(axis === 'x' ? 'resizing-x' : 'resizing-y')

    const start = axis === 'x' ? down.clientX : down.clientY
    const startSize = target.getBoundingClientRect()[property]

    handle.onpointermove = (move) => {
      const delta = ((axis === 'x' ? move.clientX : move.clientY) - start) * direction
      const size = Math.round(Math.min(Math.max(startSize + delta, min), max()))
      resize(size)
    }

    handle.onpointerup = (up) => {
      handle.releasePointerCapture(up.pointerId)
      handle.onpointermove = handle.onpointerup = null
      handle.classList.remove('dragging')
      body.classList.remove('resizing-x', 'resizing-y')
      localStorage.setItem(key, String(Math.round(target.getBoundingClientRect()[property])))
    }
  }
}
