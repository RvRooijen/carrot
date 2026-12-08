import { onSaved, saveAll } from './documents'
import { setStatus } from './ui/status'
import { onWindow } from './windows'
import type { GitResult } from '../../shared/protocol'

// The git repository the solution is in: what is changed, the branch, and running git in it. The index is not shown
// anywhere: a commit is made of the files and blocks that are checked (ui/gitTab.ts).

export type ChangeKind = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflict'

export interface FileChange {
  // As git names it, from the root of the repository with forward slashes.
  rel: string
  // On disk, as the rest of the app names files.
  path: string
  kind: ChangeKind
  // What a renamed file was called.
  from?: string
}

export interface RepoState {
  root: string
  // null: not on a branch.
  branch: string | null
  // The commit that is checked out; null in a repository without commits.
  head: string | null
  upstream: string | null
  ahead: number
  behind: number
  changes: FileChange[]
  // A merge that is not committed yet.
  merging: boolean
}

let state: RepoState | null = null
let folder: string | null = null
let separator = '/'
const listeners = new Set<() => void>()

export function gitState() {
  return state
}

// Also called once right away.
export function onGitChanged(listener: () => void) {
  listeners.add(listener)
  listener()
}

export function initGit() {
  onSaved(() => refreshGit())
  // Something can have been committed or checked out in a terminal.
  onWindow((target) => target.addEventListener('focus', () => refreshGit()))
}

// folder: where the solution is. Null when no workspace is open.
export async function setRepoFolder(path: string | null) {
  folder = path
  separator = path?.includes('\\') ? '\\' : '/'
  root = null
  state = null
  headTexts.clear()
  await refreshGit()
}

let root: string | null = null
let refreshing: Promise<void> | null = null
let again = false

// One at a time; a request that comes in while one runs is done after it.
export function refreshGit(): Promise<void> {
  if (refreshing) {
    again = true
    return refreshing
  }
  refreshing = read().finally(() => {
    refreshing = null
    if (again) {
      again = false
      refreshGit()
    }
  })
  return refreshing
}

async function read() {
  if (!folder) return change(null)
  if (!root) {
    const top = await window.ide.git(folder, ['rev-parse', '--show-toplevel'])
    if (top.code !== 0) return change(null)
    root = top.out.trim()
  }

  const [status, merge] = await Promise.all([
    window.ide.git(root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all']),
    window.ide.git(root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])
  ])
  if (status.code !== 0) return change(null)
  const next = parseStatus(root, status.out, merge.code === 0)
  if (next.head !== state?.head) headTexts.clear()
  change(next)
}

function change(next: RepoState | null) {
  if (JSON.stringify(next) === JSON.stringify(state)) return
  state = next
  for (const listener of listeners) listener()
}

export function parseStatus(repoRoot: string, text: string, merging: boolean): RepoState {
  const result: RepoState = { root: repoRoot, branch: null, head: null, upstream: null, ahead: 0, behind: 0, changes: [], merging }
  const entries = text.split('\0')
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (entry.startsWith('# branch.oid ')) result.head = entry.slice(13) === '(initial)' ? null : entry.slice(13)
    else if (entry.startsWith('# branch.head ')) result.branch = entry.slice(14) === '(detached)' ? null : entry.slice(14)
    else if (entry.startsWith('# branch.upstream ')) result.upstream = entry.slice(18)
    else if (entry.startsWith('# branch.ab ')) {
      const counts = /\+(\d+) -(\d+)/.exec(entry)
      result.ahead = Number(counts?.[1] ?? 0)
      result.behind = Number(counts?.[2] ?? 0)
    } else if (entry.startsWith('? ')) result.changes.push(fileChange(repoRoot, entry.slice(2), 'untracked'))
    else if (entry.startsWith('u ')) result.changes.push(fileChange(repoRoot, fields(entry, 10), 'conflict'))
    else if (entry.startsWith('1 ')) {
      const xy = entry.slice(2, 4)
      result.changes.push(fileChange(repoRoot, fields(entry, 8), xy.includes('D') ? 'deleted' : xy[0] === 'A' ? 'added' : 'modified'))
    } else if (entry.startsWith('2 ')) {
      // The old name is the entry after it.
      result.changes.push({ ...fileChange(repoRoot, fields(entry, 9), 'renamed'), from: entries[++i] })
    }
  }
  const order: ChangeKind[] = ['conflict', 'modified', 'renamed', 'added', 'deleted', 'untracked']
  result.changes.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.rel.localeCompare(b.rel))
  return result
}

// What is after the first so many fields, as a path can have spaces.
function fields(entry: string, skip: number) {
  let index = 0
  for (let i = 0; i < skip; i++) index = entry.indexOf(' ', index) + 1
  return entry.slice(index)
}

function fileChange(repoRoot: string, rel: string, kind: ChangeKind): FileChange {
  return { rel, path: absolute(rel, repoRoot), kind }
}

export function absolute(rel: string, repoRoot = state?.root ?? '') {
  return `${repoRoot}/${rel}`.split('/').join(separator)
}

// Null for a file outside the repository.
export function relative(path: string) {
  if (!state) return null
  const normal = path.split('\\').join('/')
  const prefix = `${state.root}/`
  return normal.toLowerCase().startsWith(prefix.toLowerCase()) ? normal.slice(prefix.length) : null
}

export function changeOf(path: string) {
  const lower = path.toLowerCase()
  return state?.changes.find((change) => change.path.toLowerCase() === lower) ?? null
}

// git in the repository. binary: see IdeBridge.git.
export async function git(args: string[], input?: string, binary = false): Promise<GitResult> {
  if (!state) return { code: -1, out: '', err: 'Not in a git repository' }
  return window.ide.git(state.root, args, input, binary)
}

// The same, but a failure is an error with what git said.
export async function gitOrThrow(args: string[], input?: string, binary = false) {
  const result = await git(args, input, binary)
  if (result.code !== 0) throw new Error((result.err || result.out).trim() || `git ${args[0]} failed`)
  return result.out
}

// What takes long or has something to say, in the Build panel. Everything is saved first, as git reads from disk.
// True when it went well.
export async function gitInPanel(label: string, args: string[]) {
  if (!state) return false
  await saveAll()
  setStatus(`${label}...`)
  const code = await window.ide.gitCommand(state.root, args)
  setStatus(code === 0 ? `${label}: done` : `${label} failed, see the Build panel`)
  await refreshGit()
  return code === 0
}

const headTexts = new Map<string, Promise<string | null>>()

// A file as it is in the last commit; null when it was not there yet.
export function headText(path: string) {
  const rel = relative(path)
  if (!rel || !state?.head) return Promise.resolve(null)
  let text = headTexts.get(rel)
  if (!text) {
    text = git(['show', `HEAD:${rel}`]).then((result) => (result.code === 0 ? result.out : null))
    headTexts.set(rel, text)
  }
  return text
}

// Every path that is not the same in two states of the repository: between the commits, and what was changed in the
// working tree in either.
export async function changedBetween(before: RepoState | null, after: RepoState | null) {
  const paths = new Set<string>()
  for (const change of [...(before?.changes ?? []), ...(after?.changes ?? [])]) {
    paths.add(change.path)
    if (change.from) paths.add(absolute(change.from, (after ?? before)!.root))
  }
  if (before?.head && after?.head && before.head !== after.head) {
    const names = await git(['diff', '--name-only', '-z', before.head, after.head])
    if (names.code !== 0) return null
    for (const rel of names.out.split('\0').filter(Boolean)) paths.add(absolute(rel))
  }
  return [...paths]
}
