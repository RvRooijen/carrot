import { saveAll } from './documents'
import { changedBetween, git, gitInPanel, gitOrThrow, gitState, refreshGit } from './git'
import { confirmModal } from './ui/confirmDialog'
import { showContextMenu, type MenuItem } from './ui/contextMenu'
import { askText } from './ui/inputDialog'
import { setStatus } from './ui/status'
import { filesChangedOnDisk } from './workspace'

// What git does to the repository as a whole: branches, and getting and sending commits. Whatever changes files on disk
// goes through changeFiles, so that the editor and the server read them again.

// Runs something that can change files of the working tree. inPanel: with its output in the Build panel, for what takes
// long or says how it went. True when git did it.
export async function changeFiles(label: string, args: string[], inPanel = true) {
  if (!gitState()) return false
  await saveAll()
  const before = gitState()
  let ok: boolean
  if (inPanel) ok = await gitInPanel(label, args)
  else {
    const result = await git(args)
    ok = result.code === 0
    setStatus(ok ? `${label}: done` : `${label} failed: ${(result.err || result.out).trim().split('\n')[0]}`)
    await refreshGit()
  }
  // Also after a failure: a merge that stopped on a conflict changed files too.
  await filesChangedOnDisk(await changedBetween(before, gitState()))
  return ok
}

export function fetch() {
  return gitInPanel('Fetch', ['fetch', '--all', '--prune', '--progress'])
}

export function pull() {
  return changeFiles('Pull', ['pull', '--progress'])
}

// A branch that is not on the remote yet goes there under its own name.
export function push() {
  const repo = gitState()
  if (!repo) return Promise.resolve(false)
  if (!repo.branch) {
    setStatus('Not on a branch, so there is nothing to push')
    return Promise.resolve(false)
  }
  return gitInPanel('Push', repo.upstream ? ['push', '--progress'] : ['push', '--progress', '-u', 'origin', repo.branch])
}

export interface Branches {
  local: string[]
  // Without the ones there is a local branch of, as `origin/name`.
  remote: string[]
}

export async function branches(): Promise<Branches> {
  const names = (await gitOrThrow(['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes'])).split('\n').filter(Boolean)
  const local = names.filter((name) => name.startsWith('refs/heads/')).map((name) => name.slice('refs/heads/'.length))
  const remote = names
    .filter((name) => name.startsWith('refs/remotes/') && !name.endsWith('/HEAD'))
    .map((name) => name.slice('refs/remotes/'.length))
    .filter((name) => !local.includes(name.slice(name.indexOf('/') + 1)))
  return { local, remote }
}

export function switchTo(branch: string) {
  return changeFiles(`Switching to ${branch}`, ['switch', branch])
}

// A remote branch becomes a local one that follows it.
function switchToRemote(name: string) {
  return changeFiles(`Switching to ${name}`, ['switch', '--track', name])
}

async function newBranch() {
  const name = (await askText('Name of the new branch, from where you are now', ''))?.trim()
  if (name) await changeFiles(`Creating ${name}`, ['switch', '-c', name], false)
}

async function merge(branch: string) {
  const current = gitState()?.branch ?? 'what is checked out'
  if (await confirmModal('Merge', `Merge ${branch} into ${current}?`, 'Merge')) await changeFiles(`Merging ${branch}`, ['merge', '--no-edit', branch])
}

async function deleteBranch(branch: string) {
  if (!(await confirmModal('Delete branch', `Delete the local branch ${branch}? Git refuses when it has commits that are in no other branch.`, 'Delete'))) return
  const result = await git(['branch', '-d', branch])
  setStatus(result.code === 0 ? `Deleted ${branch}` : (result.err || result.out).trim().split('\n')[0])
}

// The branches to go to, and what there is to do with them. more: items of whoever shows it, at the end.
export async function showBranchMenu(x: number, y: number, more: MenuItem[] = []) {
  const repo = gitState()
  if (!repo) return
  let found: Branches
  try {
    found = await branches()
  } catch (error) {
    return setStatus(String(error))
  }

  const others = found.local.filter((name) => name !== repo.branch)
  const items: MenuItem[] = [
    ...others.map((name) => ({ label: name, run: () => void switchTo(name) })),
    ...(others.length ? (['separator'] as const) : []),
    { label: 'Remote branches', items: found.remote.map((name) => ({ label: name, run: () => void switchToRemote(name) })) },
    { label: 'New branch...', run: () => void newBranch() },
    { label: 'Merge into current', items: [...others, ...found.remote].map((name) => ({ label: name, run: () => void merge(name) })) },
    { label: 'Delete branch', items: others.map((name) => ({ label: name, run: () => void deleteBranch(name) })) },
    'separator',
    { label: 'Fetch', run: () => void fetch() },
    { label: `Pull${repo.behind ? ` (${repo.behind})` : ''}`, run: () => void pull(), disabled: !repo.upstream },
    { label: `Push${repo.ahead ? ` (${repo.ahead})` : ''}`, run: () => void push(), disabled: !repo.branch },
    ...(more.length ? (['separator'] as const) : []),
    ...more
  ]
  showContextMenu(x, y, items)
}

// The branch with how many commits it is ahead of and behind its remote.
export function branchLabel() {
  const repo = gitState()
  if (!repo) return ''
  const name = repo.branch ?? (repo.head ? `(${repo.head.slice(0, 7)})` : '(no commits)')
  return `${name}${repo.ahead ? ` ↑${repo.ahead}` : ''}${repo.behind ? ` ↓${repo.behind}` : ''}${repo.merging ? ' · merging' : ''}`
}
