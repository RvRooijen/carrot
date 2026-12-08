// What changed between two texts, by line: the blocks of lines that are not the same, as Myers finds them.

export interface LineChange {
  // Lines of the old text, from the first (0 is the first line) up to the one after the last.
  oldStart: number
  oldEnd: number
  // And of the new text. An empty range is where lines went away or came in.
  newStart: number
  newEnd: number
}

// Beyond this many differences it is one block from the first to the last, as the search grows with the square of it.
const maxDifferences = 1500

export function diffLines(before: string[], after: string[]): LineChange[] {
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++
  let oldEnd = before.length
  let newEnd = after.length
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--
    newEnd--
  }
  if (start === oldEnd && start === newEnd) return []

  const a = before.slice(start, oldEnd)
  const b = after.slice(start, newEnd)
  const whole = [{ oldStart: start, oldEnd, newStart: start, newEnd }]
  if (a.length === 0 || b.length === 0) return whole

  // For every number of differences, how far each diagonal got.
  const max = Math.min(a.length + b.length, maxDifferences)
  const offset = max + 1
  let furthest = new Int32Array(2 * max + 3)
  const trace: Int32Array[] = []
  let found = -1
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(furthest.slice())
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && furthest[offset + k - 1] < furthest[offset + k + 1]) ? furthest[offset + k + 1] : furthest[offset + k - 1] + 1
      let y = x - k
      while (x < a.length && y < b.length && a[x] === b[y]) {
        x++
        y++
      }
      furthest[offset + k] = x
      if (x >= a.length && y >= b.length) {
        found = d
        break
      }
    }
    if (found < 0) furthest = furthest.slice()
  }
  if (found < 0) return whole

  // Back from the end: every step that is not along a diagonal is a line that went or came.
  const steps: { x: number; y: number; isRemoval: boolean }[] = []
  let x = a.length
  let y = b.length
  for (let d = found; d > 0; d--) {
    const row = trace[d]
    const k = x - y
    const fromBelow = k === -d || (k !== d && row[offset + k - 1] < row[offset + k + 1])
    const previousK = fromBelow ? k + 1 : k - 1
    const previousX = row[offset + previousK]
    const previousY = previousX - previousK
    steps.push({ x: previousX, y: previousY, isRemoval: !fromBelow })
    x = previousX
    y = previousY
  }
  steps.reverse()

  const changes: LineChange[] = []
  for (const step of steps) {
    const last = changes.at(-1)
    const oldLine = start + step.x
    const newLine = start + step.y
    if (last && last.oldEnd === oldLine && last.newEnd === newLine) {
      if (step.isRemoval) last.oldEnd++
      else last.newEnd++
    } else changes.push({ oldStart: oldLine, oldEnd: oldLine + (step.isRemoval ? 1 : 0), newStart: newLine, newEnd: newLine + (step.isRemoval ? 0 : 1) })
  }
  return changes
}
