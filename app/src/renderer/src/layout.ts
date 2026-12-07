// How the groups of tabs in a window are divided over it: a tree of rows and columns with a group at each end. Only the
// arithmetic; the groups themselves are placed by ui/tabs.ts.

export interface Split {
  direction: 'row' | 'column'
  children: Layout[]
  // Share of each child, together 1.
  sizes: number[]
}

// A group is just its id.
export type Layout = number | Split

export type Side = 'left' | 'right' | 'top' | 'bottom'

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

// The border between two children of a split, to drag.
export interface Sash {
  box: Box
  direction: Split['direction']
  split: Split
  // Between this child and the next.
  index: number
  // Length of the whole split in pixels.
  length: number
}

export function groupsIn(layout: Layout): number[] {
  return typeof layout === 'number' ? [layout] : layout.children.flatMap(groupsIn)
}

export function arrange(layout: Layout, box: Box) {
  const groups = new Map<number, Box>()
  const sashes: Sash[] = []

  const visit = (node: Layout, at: Box) => {
    if (typeof node === 'number') {
      groups.set(node, at)
      return
    }
    const isRow = node.direction === 'row'
    const length = isRow ? at.width : at.height
    let start = 0
    let share = 0
    node.children.forEach((child, index) => {
      share += node.sizes[index]
      // From the shares so far, so rounding never leaves a gap.
      const end = index === node.children.length - 1 ? length : Math.round(share * length)
      visit(child, isRow ? { ...at, x: at.x + start, width: end - start } : { ...at, y: at.y + start, height: end - start })
      if (index < node.children.length - 1) {
        const line = isRow ? { x: at.x + end, y: at.y, width: 0, height: at.height } : { x: at.x, y: at.y + end, width: at.width, height: 0 }
        sashes.push({ box: line, direction: node.direction, split: node, index, length })
      }
      start = end
    })
  }
  visit(layout, box)
  return { groups, sashes }
}

// Puts a new group on one side of an existing one, with half of its space.
export function insertBeside(layout: Layout, group: number, side: Side, added: number): Layout {
  const direction = side === 'left' || side === 'right' ? 'row' : 'column'
  const isBefore = side === 'left' || side === 'top'
  const pair = isBefore ? [added, group] : [group, added]
  if (layout === group) return { direction, children: pair, sizes: [0.5, 0.5] }
  if (typeof layout === 'number') return layout

  const index = layout.children.indexOf(group)
  // In a row or column that already goes that way it becomes one more child.
  if (index >= 0 && layout.direction === direction) {
    const half = layout.sizes[index] / 2
    return {
      direction,
      children: [...layout.children.slice(0, index), ...pair, ...layout.children.slice(index + 1)],
      sizes: [...layout.sizes.slice(0, index), half, half, ...layout.sizes.slice(index + 1)]
    }
  }
  return { ...layout, children: layout.children.map((child) => insertBeside(child, group, side, added)) }
}

// Takes a group out; the others get its space. null when it was the only one.
export function remove(layout: Layout, group: number): Layout | null {
  if (layout === group) return null
  if (typeof layout === 'number') return layout

  const kept = layout.children
    .map((child, index) => ({ child: remove(child, group), size: layout.sizes[index] }))
    .filter((entry): entry is { child: Layout; size: number } => entry.child !== null)
  if (kept.length === 0) return null
  if (kept.length === 1) return kept[0].child

  // A row that ended up in a row is one row.
  const parts = kept.flatMap(({ child, size }) =>
    typeof child !== 'number' && child.direction === layout.direction
      ? child.children.map((inner, index) => ({ child: inner, size: size * child.sizes[index] }))
      : [{ child, size }]
  )
  const total = parts.reduce((sum, { size }) => sum + size, 0)
  return { direction: layout.direction, children: parts.map(({ child }) => child), sizes: parts.map(({ size }) => size / total) }
}

const minimum = 120

// Moves the border to a place in pixels from where the split starts. Both sides keep a minimum size.
export function moveSash(sash: Sash, position: number) {
  const { split, index, length } = sash
  const before = split.sizes.slice(0, index).reduce((sum, size) => sum + size, 0) * length
  const both = (split.sizes[index] + split.sizes[index + 1]) * length
  const smallest = Math.min(minimum, both / 2)
  const size = Math.min(Math.max(position - before, smallest), both - smallest)
  split.sizes[index] = size / length
  split.sizes[index + 1] = (both - size) / length
}

// Where a tab that is dropped at a point in a group ends up: beside it near an edge, in it otherwise.
export function dropSide(box: Box, x: number, y: number): Side | null {
  const distances: [Side, number][] = [
    ['left', (x - box.x) / box.width],
    ['right', (box.x + box.width - x) / box.width],
    ['top', (y - box.y) / box.height],
    ['bottom', (box.y + box.height - y) / box.height]
  ]
  const [side, distance] = distances.reduce((nearest, entry) => (entry[1] < nearest[1] ? entry : nearest))
  return distance < 0.25 ? side : null
}

export function halfOf(box: Box, side: Side | null): Box {
  const half = { width: box.width / 2, height: box.height / 2 }
  if (side === 'left') return { ...box, width: half.width }
  if (side === 'right') return { ...box, x: box.x + half.width, width: half.width }
  if (side === 'top') return { ...box, height: half.height }
  if (side === 'bottom') return { ...box, y: box.y + half.height, height: half.height }
  return box
}
