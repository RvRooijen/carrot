// Dragging the border between the explorer and the editor, beside the preview, and above the bottom panel. Sizes are remembered.

interface Splitter {
  handle: HTMLElement
  target: HTMLElement
  // The size grows when dragging this way: right for the explorer, left for the preview, up for the panel.
  axis: 'x' | 'y'
  direction: 1 | -1
  min: number
  max: () => number
  key: string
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
      handle: document.getElementById('preview-splitter')!,
      target: document.getElementById('preview')!,
      axis: 'x',
      direction: -1,
      min: 200,
      max: () => editorArea.clientWidth - 250,
      key: 'size:preview'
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

function setUp({ handle, target, axis, direction, min, max, key }: Splitter) {
  const property = axis === 'x' ? 'width' : 'height'
  const saved = Number(localStorage.getItem(key))
  if (saved) target.style[property] = `${saved}px`

  handle.onpointerdown = (down) => {
    down.preventDefault()
    handle.setPointerCapture(down.pointerId)
    handle.classList.add('dragging')
    document.body.classList.add(axis === 'x' ? 'resizing-x' : 'resizing-y')

    const start = axis === 'x' ? down.clientX : down.clientY
    const startSize = target.getBoundingClientRect()[property]

    handle.onpointermove = (move) => {
      const delta = ((axis === 'x' ? move.clientX : move.clientY) - start) * direction
      const size = Math.round(Math.min(Math.max(startSize + delta, min), max()))
      target.style[property] = `${size}px`
    }

    handle.onpointerup = (up) => {
      handle.releasePointerCapture(up.pointerId)
      handle.onpointermove = handle.onpointerup = null
      handle.classList.remove('dragging')
      document.body.classList.remove('resizing-x', 'resizing-y')
      localStorage.setItem(key, String(Math.round(target.getBoundingClientRect()[property])))
    }
  }
}
