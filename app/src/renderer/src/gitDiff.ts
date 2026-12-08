// A diff as git prints it, in the blocks it is made of, and a patch made of some of those blocks again. And a file
// with a conflict, in the parts that both sides changed.

export interface Hunk {
  // The @@ line.
  header: string
  // With their first character: space, + or -, and \ for "No newline at end of file".
  lines: string[]
}

export interface FileDiff {
  // From `diff --git` up to the first block.
  header: string[]
  // The name it has now, or had when it is deleted.
  rel: string
  hunks: Hunk[]
  isBinary: boolean
}

export function parseDiff(text: string): FileDiff[] {
  const files: FileDiff[] = []
  let file: FileDiff | null = null
  let hunk: Hunk | null = null
  // How many lines the block still has, so a line of code that looks like a header is not taken for one.
  let left = 0

  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  for (const line of lines) {
    if (left <= 0 && line.startsWith('diff --git ')) {
      file = { header: [line], rel: /^diff --git a\/.* b\/(.*)$/.exec(stripReturn(line))?.[1] ?? '', hunks: [], isBinary: false }
      files.push(file)
      hunk = null
    } else if (!file) continue
    else if (left <= 0 && line.startsWith('@@ ')) {
      const counts = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line)
      left = Number(counts?.[1] ?? 1) + Number(counts?.[2] ?? 1)
      hunk = { header: line, lines: [] }
      file.hunks.push(hunk)
    } else if (hunk) {
      hunk.lines.push(line)
      if (line[0] === ' ') left -= 2
      else if (line[0] === '+' || line[0] === '-') left--
    } else {
      file.header.push(line)
      if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) file.isBinary = true
      // git puts a tab after a name with a space in it.
      const name = /^\+\+\+ b\/(.*?)\t?$/.exec(stripReturn(line))?.[1]
      if (name) file.rel = name
    }
  }
  return files
}

function stripReturn(line: string) {
  return line.endsWith('\r') ? line.slice(0, -1) : line
}

// A patch of one file with only some of its blocks. `git apply --recount` works out the line numbers again.
export function patchOf(file: FileDiff, hunks: Hunk[]) {
  return [...file.header, ...hunks.flatMap((hunk) => [hunk.header, ...hunk.lines]), ''].join('\n')
}

export function countChanges(hunks: Hunk[]) {
  let added = 0
  let removed = 0
  for (const line of hunks.flatMap((hunk) => hunk.lines)) {
    if (line[0] === '+') added++
    else if (line[0] === '-') removed++
  }
  return { added, removed }
}

export type ConflictPart =
  | { kind: 'text'; lines: string[] }
  // base: what it was before both sides changed it, when git wrote that down (merge.conflictStyle diff3).
  | { kind: 'conflict'; ours: string[]; theirs: string[]; base: string[] | null; oursName: string; theirsName: string }

// A file with conflict markers, as the parts between and in them.
export function parseConflicts(text: string): ConflictPart[] {
  const parts: ConflictPart[] = []
  let plain: string[] = []
  let conflict: Extract<ConflictPart, { kind: 'conflict' }> | null = null
  let side: 'ours' | 'base' | 'theirs' = 'ours'

  for (const line of text.split('\n')) {
    const bare = stripReturn(line)
    if (!conflict && bare.startsWith('<<<<<<< ')) {
      if (plain.length) parts.push({ kind: 'text', lines: plain })
      plain = []
      conflict = { kind: 'conflict', ours: [], theirs: [], base: null, oursName: bare.slice(8), theirsName: '' }
      side = 'ours'
    } else if (conflict && side === 'ours' && bare.startsWith('||||||| ')) {
      conflict.base = []
      side = 'base'
    } else if (conflict && side !== 'theirs' && bare === '=======') side = 'theirs'
    else if (conflict && side === 'theirs' && bare.startsWith('>>>>>>> ')) {
      conflict.theirsName = bare.slice(8)
      parts.push(conflict)
      conflict = null
    } else if (!conflict) plain.push(line)
    else if (side === 'ours') conflict.ours.push(line)
    else if (side === 'base') conflict.base!.push(line)
    else conflict.theirs.push(line)
  }
  // A marker that is never closed is just text.
  if (conflict) plain.push(`<<<<<<< ${conflict.oursName}`, ...conflict.ours, ...(conflict.base ? ['|||||||', ...conflict.base] : []), ...(side === 'theirs' ? ['=======', ...conflict.theirs] : []))
  if (plain.length) parts.push({ kind: 'text', lines: plain })
  return parts
}

// The text again, with of every conflict what `take` says to keep; null leaves its markers as they were.
export function resolveConflicts(parts: ConflictPart[], take: (index: number) => string[] | null) {
  let index = 0
  const lines: string[] = []
  for (const part of parts) {
    if (part.kind === 'text') lines.push(...part.lines)
    else {
      const kept = take(index++)
      if (kept) lines.push(...kept)
      else lines.push(`<<<<<<< ${part.oursName}`, ...part.ours, ...(part.base ? ['||||||| base', ...part.base] : []), '=======', ...part.theirs, `>>>>>>> ${part.theirsName}`)
    }
  }
  return lines.join('\n')
}
