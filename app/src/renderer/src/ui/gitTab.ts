import { openDocument, openPage, saveAll, writeDocument } from '../documents'
import { absolute, git, gitOrThrow, gitState, onGitChanged, refreshGit, type FileChange } from '../git'
import { branchLabel, changeFiles, fetch, pull, push, showBranchMenu } from '../gitActions'
import { countChanges, parseConflicts, parseDiff, patchOf, resolveConflicts, type ConflictPart, type FileDiff, type Hunk } from '../gitDiff'
import { rpc } from '../rpc'
import { filesChangedOnDisk } from '../workspace'
import { confirmModal } from './confirmDialog'
import { showContextMenu } from './contextMenu'
import { icons } from './icons'
import { askText } from './inputDialog'
import { addSplitter } from './splitters'
import { setStatus } from './status'
import { addPage, isPageShown, type Page } from './tabs'

// A tab for git. Changes: the files that are changed with a check mark each, the diff of the one that is chosen with
// a check mark per block, and a message to commit what is checked with. The files are one list or in their folders,
// and the arrow keys go from one to the next. History: the commits, of the repository or
// of one file. Stashes: what was put aside. There is no index to see: a commit is what is checked.

const gitId = 'ide:git'

type View = 'changes' | 'history' | 'stashes'

const pane = document.createElement('div')
pane.id = 'git'
pane.innerHTML = `
  <div class="git-bar">
    <div class="git-segments">
      <button class="view" data-view="changes">${icons.changes}<span>Changes</span><span class="badge"></span></button>
      <button class="view" data-view="history">${icons.history}<span>History</span></button>
      <button class="view" data-view="stashes">${icons.stash}<span>Stashes</span></button>
    </div>
    <span class="spacer"></span>
    <div class="git-segments">
      <button class="layout" data-layout="inline" title="A diff as one text, with the old and new lines under each other">${icons.diffInline}</button>
      <button class="layout" data-layout="split" title="A diff as before and after beside each other">${icons.diffSplit}</button>
    </div>
    <span class="divider"></span>
    <button class="branch" title="Branches: switch, make, merge and delete">${icons.branch}<span class="label"></span>${icons.chevronDown}</button>
    <div class="git-segments">
      <button class="fetch" title="Get what is new on the remote, without changing your files">${icons.fetch}<span>Fetch</span></button>
      <button class="pull" title="Get the commits of the remote into your branch">${icons.pull}<span>Pull</span><span class="badge"></span></button>
      <button class="push" title="Send your commits to the remote">${icons.push}<span>Push</span><span class="badge"></span></button>
    </div>
  </div>
  <div class="git-note" hidden></div>
  <div class="git-view" data-view="changes">
    <div class="git-side">
      <div class="git-files"></div>
      <div class="splitter horizontal"></div>
      <div class="git-commit">
        <textarea class="message" placeholder="Commit message" spellcheck="false"></textarea>
        <div class="git-commit-buttons">
          <label title="Change the last commit instead of making a new one"><input class="amend" type="checkbox" /> Amend</label>
          <span class="spacer"></span>
          <button class="commit primary" title="Commit what is checked (Ctrl+Enter)">${icons.check}<span>Commit</span></button>
          <button class="commit-push" title="Commit what is checked and send it to the remote">${icons.push}<span>Commit and push</span></button>
        </div>
      </div>
    </div>
    <div class="splitter vertical"></div>
    <div class="git-main"></div>
  </div>
  <div class="git-view" data-view="history">
    <div class="git-side">
      <div class="git-filter" hidden></div>
      <div class="git-commits"></div>
    </div>
    <div class="splitter vertical"></div>
    <div class="git-main"></div>
  </div>
  <div class="git-view" data-view="stashes">
    <div class="git-side">
      <div class="git-stash-bar"><button class="stash" title="Put what is changed aside, to get it back later">${icons.stash}<span>Stash changes...</span></button></div>
      <div class="git-stashes"></div>
    </div>
    <div class="splitter vertical"></div>
    <div class="git-main"></div>
  </div>`

const query = <T extends HTMLElement>(selector: string) => pane.querySelector<T>(selector)!
const note = query('.git-note')
const fileList = query('.git-files')
const messageBox = query<HTMLTextAreaElement>('.message')
const amendBox = query<HTMLInputElement>('.amend')
const commitButton = query<HTMLButtonElement>('.commit')
const commitPushButton = query<HTMLButtonElement>('.commit-push')
const branchButton = query<HTMLButtonElement>('.branch')
const changesMain = query('.git-view[data-view="changes"] .git-main')
const historyMain = query('.git-view[data-view="history"] .git-main')
const stashMain = query('.git-view[data-view="stashes"] .git-main')
const commitList = query('.git-commits')
const historyFilter = query('.git-filter')
const stashList = query('.git-stashes')

const tab: Page = {
  title: 'Git',
  icon: icons.git,
  element: pane,
  onShow: () => {
    // Git reads from disk, so what is in the editor has to be there.
    void saveAll().then(() => refreshGit())
    showView(view)
  },
  onClose: () => {}
}

let view: View = 'changes'
let busy = false

// ---- Changes

// The file the diff is of.
let selected: string | null = null
// Files that do not go into the commit, and of a file the blocks that do not, by their number in its diff.
const unchecked = new Set<string>()
const uncheckedHunks = new Map<string, Set<number>>()
// Files that were in the list before, to leave a new file unchecked only the first time it is seen.
const seen = new Set<string>()
// The diff on the right with the file it is of.
let shown: { rel: string; diff: FileDiff | null } | null = null
// A diff as before and after beside each other, or as one text.
let sideBySide = localStorage.getItem('git:sideBySide') === 'on'
// In their folders, or as one list with the folder behind each name.
let asTree = localStorage.getItem('git:tree') === 'on'
const closedFolders = new Set<string>()
// The files as they are listed from top to bottom, for the arrow keys.
let listed: FileChange[] = []

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const created = document.createElement(tag)
  if (className) created.className = className
  if (text) created.textContent = text
  return created
}

// icon: one of icons, in front of the text; without text it is the whole button.
function button(text: string, onClick: () => void, title = '', icon = '') {
  const created = element('button')
  if (icon) created.innerHTML = icon
  if (text) created.append(element('span', '', text))
  created.title = title
  created.onclick = (event) => {
    event.stopPropagation()
    onClick()
  }
  return created
}

function say(text: string, isError = false) {
  note.hidden = !text
  note.textContent = text
  note.classList.toggle('error', isError)
}

export function isGit(id: string) {
  return id === gitId
}

// For tabs that come back after a restart.
export function gitPage(id: string) {
  return id === gitId ? tab : null
}

// history: the path of a file or folder to show the commits of.
export async function openGit(open: View = 'changes', history?: string) {
  addPage(gitId, tab)
  if (history !== undefined) historyOf = history
  view = open
  await openPage(gitId)
  showView(open)
}

export function initGitTab() {
  for (const each of pane.querySelectorAll<HTMLButtonElement>('.git-bar .view')) each.onclick = () => showView(each.dataset.view as View)
  const layouts = [...pane.querySelectorAll<HTMLButtonElement>('.git-bar .layout')]
  const showLayout = () => layouts.forEach((each) => each.classList.toggle('active', (each.dataset.layout === 'split') === sideBySide))
  showLayout()
  for (const each of layouts) {
    each.onclick = () => {
      sideBySide = each.dataset.layout === 'split'
      localStorage.setItem('git:sideBySide', sideBySide ? 'on' : 'off')
      showLayout()
      showView(view)
    }
  }
  query<HTMLButtonElement>('.fetch').onclick = () => void fetch()
  query<HTMLButtonElement>('.pull').onclick = () => void pull()
  query<HTMLButtonElement>('.push').onclick = () => void push()
  branchButton.onclick = () => {
    const box = branchButton.getBoundingClientRect()
    void showBranchMenu(box.left, box.bottom + 2)
  }
  commitButton.onclick = () => void commit(false)
  commitPushButton.onclick = () => void commit(true)
  amendBox.onchange = async () => {
    if (amendBox.checked && !messageBox.value.trim()) messageBox.value = (await git(['log', '-1', '--format=%B'])).out.trim()
  }
  query<HTMLButtonElement>('.stash').onclick = () => void stashChanges()
  messageBox.onkeydown = (event) => {
    if (event.key === 'Enter' && event.ctrlKey) void commit(false)
  }
  // The borders drag like the others of the app. The column on the left is as wide in every view.
  const sides = [...pane.querySelectorAll<HTMLElement>('.git-side')]
  for (const handle of pane.querySelectorAll<HTMLElement>('.splitter.vertical')) {
    const side = handle.previousElementSibling as HTMLElement
    addSplitter({ handle, target: side, alike: sides.filter((other) => other !== side), axis: 'x', direction: 1, min: 180, max: () => pane.clientWidth - 240, key: 'size:git-side' })
  }
  addSplitter({ handle: query('.splitter.horizontal'), target: query('.git-commit'), axis: 'y', direction: -1, min: 90, max: () => pane.clientHeight - 160, key: 'size:git-commit' })
  fileList.tabIndex = 0
  fileList.onkeydown = onFileKey
  commitList.tabIndex = 0
  commitList.onkeydown = onCommitKey
  onGitChanged(() => {
    if (isPageShown(gitId)) render()
  })
}

function showView(next: View) {
  view = next
  for (const each of pane.querySelectorAll<HTMLElement>('.git-bar .view')) each.classList.toggle('active', each.dataset.view === view)
  for (const each of pane.querySelectorAll<HTMLElement>('.git-view')) each.classList.toggle('active', each.dataset.view === view)
  render()
  if (view === 'history') void loadHistory()
  if (view === 'stashes') void loadStashes()
}

function render() {
  const repo = gitState()
  branchButton.querySelector('.label')!.textContent = repo ? branchLabel() : 'No repository'
  query('.view[data-view="changes"] .badge').textContent = repo?.changes.length ? String(repo.changes.length) : ''
  query('.pull .badge').textContent = repo?.behind ? String(repo.behind) : ''
  query('.push .badge').textContent = repo?.ahead ? String(repo.ahead) : ''
  pane.classList.toggle('no-repo', !repo)
  if (!repo) {
    fileList.replaceChildren(element('div', 'git-empty', 'The solution is not in a git repository.'))
    changesMain.replaceChildren()
    return
  }
  if (view === 'changes') renderChanges()
}

function renderChanges() {
  const repo = gitState()!
  const present = new Set(repo.changes.map((change) => change.rel))
  for (const change of repo.changes) {
    // A new file is only committed when you say so.
    if (!seen.has(change.rel) && change.kind === 'untracked') unchecked.add(change.rel)
    seen.add(change.rel)
  }
  for (const rel of [...seen]) {
    if (present.has(rel)) continue
    seen.delete(rel)
    unchecked.delete(rel)
    uncheckedHunks.delete(rel)
  }
  if (selected && !present.has(selected)) selected = null
  selected ??= repo.changes[0]?.rel ?? null

  const all = element('div', 'git-all')
  const allLabel = element('label')
  const allBox = checkBox(repo.changes)
  const count = repo.changes.length
  allLabel.append(allBox, `${count} changed file${count === 1 ? '' : 's'}${repo.merging ? ', in a merge' : ''}`)
  const layout = element('div', 'git-segments')
  for (const tree of [false, true]) {
    const choice = button('', () => {
      asTree = tree
      localStorage.setItem('git:tree', asTree ? 'on' : 'off')
      renderChanges()
    }, tree ? 'The files in their folders' : 'The files as one list', tree ? icons.tree : icons.list)
    choice.classList.toggle('active', tree === asTree)
    layout.append(choice)
  }
  all.append(allLabel, element('span', 'spacer'), layout)

  listed = []
  const rows = asTree ? folderRows(folderOf(repo.changes), 0) : repo.changes.map((change) => fileRow(change, 0, true))
  const hadFocus = fileList.contains(fileList.ownerDocument.activeElement)
  fileList.replaceChildren(all, ...(rows.length ? rows : [element('div', 'git-empty', 'Nothing is changed.')]))
  // A check mark that had it is gone, and the arrow keys go on from the list.
  if (hadFocus) fileList.focus()

  commitButton.disabled = commitPushButton.disabled = busy
  void showDiff()
}

// A check mark for some files together: on when all of them go into the commit, and half when some do.
function checkBox(changes: FileChange[]) {
  const box = element('input')
  box.type = 'checkbox'
  const choosable = changes.filter((change) => change.kind !== 'conflict')
  box.checked = choosable.length > 0 && choosable.every((change) => !unchecked.has(change.rel))
  box.indeterminate = (!box.checked && choosable.some((change) => !unchecked.has(change.rel))) || (box.checked && choosable.some((change) => uncheckedHunks.get(change.rel)?.size))
  box.disabled = choosable.length === 0
  box.onclick = (event) => event.stopPropagation()
  box.onchange = () => {
    for (const change of choosable) check(change, box.checked)
    renderChanges()
  }
  return box
}

function check(change: FileChange, checked: boolean) {
  if (change.kind === 'conflict') return
  if (checked) unchecked.delete(change.rel)
  else unchecked.add(change.rel)
  uncheckedHunks.delete(change.rel)
}

// withFolder: the folder behind the name, as it is in a list.
function fileRow(change: FileChange, depth: number, withFolder: boolean) {
  listed.push(change)
  const row = element('div', `git-file ${change.kind}`)
  row.classList.toggle('selected', change.rel === selected)
  // In a folder, past the arrow that the folders have.
  row.style.paddingLeft = `${8 + depth * 16 + (withFolder ? 0 : 18)}px`
  const slash = change.rel.lastIndexOf('/')
  const kind = element('span', 'kind', { modified: 'M', added: 'A', deleted: 'D', renamed: 'R', untracked: '?', conflict: '!' }[change.kind])
  kind.title = change.kind
  row.append(checkBox([change]), kind, element('span', 'name', change.rel.slice(slash + 1)))
  if (withFolder) row.append(element('span', 'folder', change.rel.slice(0, Math.max(slash, 0))))
  row.title = change.from ? `${change.from} → ${change.rel}` : change.rel
  row.onclick = () => {
    selected = change.rel
    fileList.focus()
    renderChanges()
  }
  row.ondblclick = () => change.kind !== 'deleted' && openDocument(change.path)
  row.oncontextmenu = (event) => {
    event.preventDefault()
    showContextMenu(event.clientX, event.clientY, [
      { label: 'Open', run: () => void openDocument(change.path), disabled: change.kind === 'deleted' },
      { label: 'History', run: () => void openGit('history', change.path), disabled: change.kind === 'untracked' },
      { label: 'Show in Explorer', run: () => void window.ide.showInFolder(change.path), disabled: change.kind === 'deleted' },
      'separator',
      { label: change.kind === 'untracked' || change.kind === 'added' ? 'Delete...' : 'Revert...', run: () => void revertFile(change) }
    ])
  }
  return row
}

interface Folder {
  name: string
  // From the root of the repository.
  path: string
  folders: Folder[]
  files: FileChange[]
}

function folderOf(changes: FileChange[]) {
  const root: Folder = { name: '', path: '', folders: [], files: [] }
  for (const change of changes) {
    let folder = root
    for (const part of change.rel.split('/').slice(0, -1)) {
      let next = folder.folders.find((candidate) => candidate.name === part)
      if (!next) folder.folders.push((next = { name: part, path: folder.path ? `${folder.path}/${part}` : part, folders: [], files: [] }))
      folder = next
    }
    folder.files.push(change)
  }
  return root
}

function filesUnder(folder: Folder): FileChange[] {
  return [...folder.folders.flatMap(filesUnder), ...folder.files]
}

function folderRows(folder: Folder, depth: number): HTMLElement[] {
  const byName = <T extends { name?: string; rel?: string }>(a: T, b: T) => (a.name ?? a.rel!).localeCompare(b.name ?? b.rel!, undefined, { sensitivity: 'base' })
  const rows: HTMLElement[] = []
  for (let inner of [...folder.folders].sort(byName)) {
    // Folders with nothing but one folder in them are one row: src/App/Components.
    let name = inner.name
    while (inner.files.length === 0 && inner.folders.length === 1) {
      inner = inner.folders[0]
      name += `/${inner.name}`
    }
    const path = inner.path
    const isOpen = !closedFolders.has(path)
    const row = element('div', 'git-folder')
    row.style.paddingLeft = `${8 + depth * 16}px`
    const chevron = element('span', 'chevron')
    chevron.innerHTML = isOpen ? icons.chevronDown : icons.chevronRight
    row.append(chevron, checkBox(filesUnder(inner)), element('span', 'name', name))
    row.title = path
    row.onclick = () => {
      if (!closedFolders.delete(path)) closedFolders.add(path)
      renderChanges()
    }
    const inside = filesUnder(inner)
    row.oncontextmenu = (event) => {
      event.preventDefault()
      const set = (checked: boolean) => {
        for (const change of inside) check(change, checked)
        renderChanges()
      }
      showContextMenu(event.clientX, event.clientY, [
        { label: 'Check all in it', run: () => set(true) },
        { label: 'Uncheck all in it', run: () => set(false) },
        'separator',
        { label: 'History', run: () => void openGit('history', absolute(path)) },
        { label: 'Show in Explorer', run: () => void window.ide.showInFolder(absolute(path)) },
        'separator',
        { label: inside.every((change) => change.kind === 'untracked' || change.kind === 'added') ? 'Delete all in it...' : 'Revert all in it...', run: () => void revertFiles(inside.filter((change) => change.kind !== 'conflict'), `everything in ${path}`) }
      ])
    }
    rows.push(row)
    if (isOpen) rows.push(...folderRows(inner, depth + 1))
  }
  rows.push(...[...folder.files].sort(byName).map((change) => fileRow(change, depth, false)))
  return rows
}

// Up and down go to the file before and after, Space checks it and Enter opens it.
function onFileKey(event: KeyboardEvent) {
  const index = listed.findIndex((change) => change.rel === selected)
  const to = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: listed.length - 1 }[event.key]
  const current = listed[index]
  if (to !== undefined) {
    const next = listed[Math.min(Math.max(to, 0), listed.length - 1)]
    if (next && next.rel !== selected) {
      selected = next.rel
      renderChanges()
      fileList.querySelector('.git-file.selected')?.scrollIntoView({ block: 'nearest' })
    }
  } else if (event.key === ' ' && current) {
    check(current, unchecked.has(current.rel))
    renderChanges()
  } else if (event.key === 'Enter' && current && current.kind !== 'deleted') void openDocument(current.path)
  else return
  event.preventDefault()
}

async function workingDiff(change: FileChange, binary = false) {
  const head = gitState()?.head
  const args =
    change.kind === 'untracked' || !head
      ? ['diff', '--no-index', '--', '/dev/null', change.rel]
      : ['diff', 'HEAD', '-M', '--', ...(change.from ? [change.from] : []), change.rel]
  const result = await git(args, undefined, binary)
  // Without an index to compare with, git says with its exit code that there is a difference.
  return parseDiff(result.out)[0] ?? null
}

async function showDiff() {
  const repo = gitState()
  const change = repo?.changes.find((candidate) => candidate.rel === selected)
  if (!change) {
    shown = null
    return changesMain.replaceChildren(element('div', 'git-empty', repo?.changes.length ? 'Choose a file to see what changed in it.' : ''))
  }
  if (change.kind === 'conflict') {
    shown = null
    return showConflict(change)
  }

  const diff = await workingDiff(change)
  if (selected !== change.rel) return
  // Its blocks are not the ones the check marks were for.
  if (shown?.rel === change.rel && JSON.stringify(shown.diff?.hunks) !== JSON.stringify(diff?.hunks)) uncheckedHunks.delete(change.rel)
  shown = { rel: change.rel, diff }

  const head = element('div', 'git-diff-head')
  head.append(
    element('span', 'path', change.from ? `${change.from} → ${change.rel}` : change.rel),
    button('Open', () => void openDocument(change.path), 'Open the file in the editor', icons.open),
    change.kind === 'untracked' || change.kind === 'added'
      ? button('Delete...', () => void revertFile(change), 'It is in no commit yet', icons.trash)
      : button('Revert...', () => void revertFile(change), 'Back to how it is in the last commit', icons.revert)
  )
  if (change.kind === 'deleted') head.querySelector('button')!.remove()

  // Only of a file that is changed there are blocks to choose from; a new or deleted one goes as a whole.
  const canChoose = change.kind === 'modified' && !!diff && !diff.isBinary
  const off = uncheckedHunks.get(change.rel) ?? new Set<number>()
  const body = diffBody(diff, canChoose
    ? {
        isChecked: (index) => !unchecked.has(change.rel) && !off.has(index),
        onCheck: (index, checked) => {
          const next = new Set(uncheckedHunks.get(change.rel) ?? [])
          // Checking a block of a file that was left out takes the file in, with only that block.
          if (unchecked.has(change.rel) && checked) {
            unchecked.delete(change.rel)
            diff!.hunks.forEach((_, other) => next.add(other))
          }
          if (checked) next.delete(index)
          else next.add(index)
          if (next.size === diff!.hunks.length) {
            unchecked.add(change.rel)
            next.clear()
          }
          uncheckedHunks.set(change.rel, next)
          renderChanges()
        },
        onRevert: (index) => void revertHunk(change, index)
      }
    : undefined)
  changesMain.replaceChildren(head, body)
}

interface HunkChoices {
  isChecked: (index: number) => boolean
  onCheck: (index: number, checked: boolean) => void
  onRevert: (index: number) => void
}

// The blocks of a diff with line numbers of before and after. choices: a check mark and a revert per block.
function diffBody(diff: FileDiff | null, choices?: HunkChoices) {
  const body = element('div', 'git-diff')
  if (!diff) body.append(element('div', 'git-empty', 'No differences in the text of this file.'))
  else if (diff.isBinary) body.append(element('div', 'git-empty', 'A binary file.'))
  else if (diff.hunks.length === 0) body.append(element('div', 'git-empty', 'Only the name or the mode of the file changed.'))

  diff?.hunks.forEach((hunk, index) => {
    const head = element('div', 'git-hunk-head')
    if (choices) {
      const box = element('input')
      box.type = 'checkbox'
      box.checked = choices.isChecked(index)
      box.title = 'Commit this block'
      box.onchange = () => choices.onCheck(index, box.checked)
      head.append(box)
    }
    head.append(element('span', 'range', stripReturn(hunk.header)))
    if (choices) head.append(button('Revert block', () => choices.onRevert(index), 'Put back what was there in the last commit', icons.revert))
    body.append(head, hunkLines(hunk))
  })
  return body
}

function stripReturn(line: string) {
  return line.endsWith('\r') ? line.slice(0, -1) : line
}

function hunkLines(hunk: Hunk) {
  const start = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(hunk.header)
  let before = Number(start?.[1] ?? 1)
  let after = Number(start?.[2] ?? 1)
  const block = element('div', sideBySide ? 'git-lines split' : 'git-lines')
  const text = (line: string) => stripReturn(line.slice(1))

  if (!sideBySide) {
    for (const line of hunk.lines) {
      const kind = line[0] === '+' ? 'added' : line[0] === '-' ? 'removed' : line[0] === '\\' ? 'meta' : 'same'
      const row = element('div', `git-line ${kind}`)
      const old = element('span', 'number', kind === 'added' || kind === 'meta' ? '' : String(before++))
      const now = element('span', 'number', kind === 'removed' || kind === 'meta' ? '' : String(after++))
      row.append(old, now, element('span', 'sign', kind === 'same' ? ' ' : line[0]), element('span', 'text', text(line)))
      block.append(row)
    }
    return block
  }

  // What was there on the left and what is there now on the right. Lines that were replaced are beside each other,
  // the first that went beside the first that came.
  const half = (number: number | null, content: string, kind: string) => [element('span', `number ${kind}`, number === null ? '' : String(number)), element('span', `text ${kind}`, content)]
  const row = (left: HTMLElement[], right: HTMLElement[]) => {
    const line = element('div', 'git-line')
    line.append(...left, ...right)
    block.append(line)
  }
  const lines = hunk.lines.filter((line) => line[0] !== '\\')
  for (let i = 0; i < lines.length; ) {
    if (lines[i][0] === ' ') {
      row(half(before++, text(lines[i]), 'same'), half(after++, text(lines[i]), 'same'))
      i++
      continue
    }
    const removed: string[] = []
    const added: string[] = []
    for (; i < lines.length && lines[i][0] === '-'; i++) removed.push(lines[i])
    for (; i < lines.length && lines[i][0] === '+'; i++) added.push(lines[i])
    for (let n = 0; n < Math.max(removed.length, added.length); n++) {
      row(
        n < removed.length ? half(before++, text(removed[n]), 'removed') : half(null, '', 'none'),
        n < added.length ? half(after++, text(added[n]), 'added') : half(null, '', 'none')
      )
    }
  }
  return block
}

function revertFile(change: FileChange) {
  return revertFiles([change], change.rel)
}

// what: the file or folder as it is named in the question.
async function revertFiles(changes: FileChange[], what: string) {
  const isNew = (change: FileChange) => change.kind === 'untracked' || change.kind === 'added'
  const fresh = changes.filter(isNew).length
  if (changes.length === 0) return
  const onlyNew = fresh === changes.length
  const question = onlyNew
    ? `Delete ${what}? ${changes.length === 1 ? 'It is' : `These ${changes.length} files are`} in no commit, so ${changes.length === 1 ? 'it is' : 'they are'} gone for good.`
    : `Put ${what} back as it is in the last commit? What you changed in ${changes.length === 1 ? 'it' : `these ${changes.length} files`} is gone for good${fresh ? `, and the ${fresh} new file${fresh === 1 ? '' : 's'} in it ${fresh === 1 ? 'is' : 'are'} deleted` : ''}.`
  if (!(await confirmModal(onlyNew ? 'Delete' : 'Revert', question, onlyNew ? 'Delete' : 'Revert'))) return

  await saveAll()
  try {
    for (const change of changes) {
      if (change.kind === 'untracked') await rpc('deleteFile', { path: change.path })
      else if (change.kind === 'added') {
        await gitOrThrow(['rm', '-q', '-f', '--cached', '--', change.rel])
        await rpc('deleteFile', { path: change.path })
      } else if (change.kind === 'renamed') {
        await gitOrThrow(['reset', '-q', '--', change.from!, change.rel])
        await gitOrThrow(['checkout', 'HEAD', '--', change.from!])
        await rpc('deleteFile', { path: change.path })
      } else if (change.kind !== 'conflict') await gitOrThrow(['checkout', 'HEAD', '--', change.rel])
    }
    say('')
  } catch (error) {
    say(error instanceof Error ? error.message : String(error), true)
  }
  await refreshGit()
  await filesChangedOnDisk(changes.flatMap((change) => [change.path, ...(change.from ? [absolute(change.from)] : [])]))
}

async function revertHunk(change: FileChange, index: number) {
  await saveAll()
  // Byte for byte, as the patch has to fit a file in any encoding.
  const diff = await workingDiff(change, true)
  if (!diff) return
  if (diff.hunks.length !== shown?.diff?.hunks.length) {
    say('The file changed in the meantime; look at the blocks again.', true)
    return refreshGit().then(render)
  }
  const result = await git(['apply', '-R', '--recount', '--whitespace=nowarn', '-'], patchOf(diff, [diff.hunks[index]]), true)
  say(result.code === 0 ? '' : (result.err || result.out).trim(), result.code !== 0)
  uncheckedHunks.delete(change.rel)
  await refreshGit()
  await filesChangedOnDisk([change.path])
  render()
}

async function commit(andPush: boolean) {
  const repo = gitState()
  if (!repo || busy) return
  const message = messageBox.value.trim()
  const chosen = repo.changes.filter((change) => !unchecked.has(change.rel))
  if (repo.changes.some((change) => change.kind === 'conflict')) return say('Solve the conflicts first: choose a file with a ! to see them.', true)
  if (!message && !repo.merging) return say('Write a commit message first.', true)
  if (chosen.length === 0 && !amendBox.checked && !repo.merging) return say('Check the files to commit.', true)

  busy = true
  commitButton.disabled = commitPushButton.disabled = true
  say('')
  try {
    await saveAll()
    const names = (changes: FileChange[]) => changes.flatMap((change) => (change.from ? [change.from, change.rel] : [change.rel])).join('\0')
    const add = (changes: FileChange[]) => (changes.length ? gitOrThrow(['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], names(changes)) : Promise.resolve(''))

    if (repo.merging) await add(chosen)
    else {
      // The index is made again from what is checked, whatever was in it.
      if (repo.head) await gitOrThrow(['reset', '-q'])
      else await gitOrThrow(['rm', '-r', '-q', '--cached', '--ignore-unmatch', '.'])
      const partly = chosen.filter((change) => change.kind === 'modified' && uncheckedHunks.get(change.rel)?.size)
      await add(chosen.filter((change) => !partly.includes(change)))
      for (const change of partly) {
        const off = uncheckedHunks.get(change.rel)!
        const diff = await workingDiff(change, true)
        const known = shown?.rel === change.rel ? shown.diff?.hunks.length : undefined
        if (!diff || (known !== undefined && known !== diff.hunks.length) || [...off].some((index) => index >= diff.hunks.length)) {
          throw new Error(`${change.rel} changed after its blocks were chosen; look at it again.`)
        }
        const keep = diff.hunks.filter((_, index) => !off.has(index))
        await gitOrThrow(['apply', '--cached', '--recount', '--whitespace=nowarn', '-'], patchOf(diff, keep), true)
      }
    }

    await gitOrThrow(['commit', ...(amendBox.checked ? ['--amend'] : []), ...(message ? ['-F', '-'] : ['--no-edit'])], message || undefined)
    messageBox.value = ''
    amendBox.checked = false
    uncheckedHunks.clear()
    setStatus(`Committed: ${message.split('\n')[0]}`)
    await refreshGit()
    if (andPush) await push()
  } catch (error) {
    say(error instanceof Error ? error.message : String(error), true)
    await refreshGit()
  } finally {
    busy = false
    render()
  }
}

// ---- Conflicts

async function showConflict(change: FileChange) {
  let text: string
  try {
    text = await rpc('getDocumentText', { path: change.path })
  } catch {
    // Deleted on one side: there is no text to choose parts of.
    const head = element('div', 'git-diff-head')
    head.append(
      element('span', 'path', `${change.rel}: changed on one side and deleted on the other`),
      button('Keep the file', () => void takeWhole(change, 'add')),
      button('Delete the file', () => void takeWhole(change, 'rm'))
    )
    return changesMain.replaceChildren(head)
  }
  if (selected !== change.rel) return

  const parts = parseConflicts(text)
  const conflicts = parts.filter((part): part is Extract<ConflictPart, { kind: 'conflict' }> => part.kind === 'conflict')
  const write = async (take: (index: number) => string[] | null) => {
    await writeDocument(change.path, resolveConflicts(parts, take))
    await refreshGit()
    render()
  }

  const head = element('div', 'git-diff-head')
  head.append(element('span', 'path', `${change.rel}: ${conflicts.length} conflict${conflicts.length === 1 ? '' : 's'} left`), button('Open', () => void openDocument(change.path), 'Solve it by hand in the editor', icons.open))
  if (conflicts.length) {
    head.append(
      button('Take all of ours', () => void write((index) => conflicts[index].ours)),
      button('Take all of theirs', () => void write((index) => conflicts[index].theirs))
    )
  }
  const done = button('Mark as solved', () => void takeWhole(change, 'add'), 'The file is as it should be', icons.check)
  done.disabled = conflicts.length > 0
  done.className = 'primary'
  head.append(done)

  const body = element('div', 'git-conflicts')
  if (!conflicts.length) body.append(element('div', 'git-empty', 'No conflict markers left in this file. Mark it as solved to go on.'))
  conflicts.forEach((conflict, number) => {
    const only = (lines: string[]) => (index: number) => (index === number ? lines : null)
    const block = element('div', 'git-conflict')
    const bar = element('div', 'git-hunk-head')
    bar.append(
      element('span', 'range', `Conflict ${number + 1}`),
      button('Take ours', () => void write(only(conflict.ours))),
      button('Take theirs', () => void write(only(conflict.theirs))),
      button('Take both', () => void write(only([...conflict.ours, ...conflict.theirs])))
    )
    const sides = element('div', 'git-sides')
    const side = (title: string, lines: string[], kind: string) => {
      const column = element('div', `git-side-text ${kind}`)
      column.append(element('div', 'title', title), element('pre', '', lines.map(stripReturn).join('\n')))
      return column
    }
    sides.append(side(`Ours (${conflict.oursName})`, conflict.ours, 'ours'))
    if (conflict.base) sides.append(side('Before', conflict.base, 'base'))
    sides.append(side(`Theirs (${conflict.theirsName})`, conflict.theirs, 'theirs'))
    block.append(bar, sides)
    body.append(block)
  })
  changesMain.replaceChildren(head, body)
}

async function takeWhole(change: FileChange, how: 'add' | 'rm') {
  await saveAll()
  const result = await git(how === 'add' ? ['add', '--', change.rel] : ['rm', '-q', '-f', '--', change.rel])
  say(result.code === 0 ? '' : (result.err || result.out).trim(), result.code !== 0)
  await refreshGit()
  if (how === 'rm') await filesChangedOnDisk([change.path])
  render()
}

// ---- History

interface Commit {
  hash: string
  short: string
  author: string
  date: string
  refs: string
  subject: string
}

const pageSize = 200
// The path of the file or folder the history is of; null for the whole repository.
let historyOf: string | null = null
let commits: Commit[] = []
let hasMore = false
let selectedCommit: string | null = null

async function loadHistory(more = false) {
  const repo = gitState()
  if (!repo) return
  const rel = historyOf ? historyOf.split('\\').join('/').slice(repo.root.length + 1) : null
  historyFilter.hidden = !rel
  if (rel) {
    historyFilter.replaceChildren(
      element('span', 'path', `History of ${rel}`),
      button('All commits', () => {
        historyOf = null
        void loadHistory()
      })
    )
  }

  const skip = more ? commits.length : 0
  const format = ['%H', '%h', '%an', '%ad', '%D', '%s'].join('%x1f') + '%x1e'
  const result = await git(['log', `--max-count=${pageSize + 1}`, `--skip=${skip}`, `--format=${format}`, '--date=format:%Y-%m-%d %H:%M', ...(rel ? [...(/\.[^./]+$/.test(rel) ? ['--follow'] : []), '--', rel] : [])])
  const found = result.out
    .split('\x1e')
    .map((entry) => entry.replace(/^\n/, '').split('\x1f'))
    .filter((fields) => fields.length === 6)
    .map(([hash, short, author, date, refs, subject]) => ({ hash, short, author, date, refs, subject }))
  hasMore = found.length > pageSize
  commits = [...(more ? commits : []), ...found.slice(0, pageSize)]
  if (!commits.some((commit) => commit.hash === selectedCommit)) selectedCommit = commits[0]?.hash ?? null
  renderHistory()
  void showCommit()
}

function renderHistory() {
  const rows: HTMLElement[] = commits.map((commit) => {
    const row = element('div', 'git-commit-row')
    row.classList.toggle('selected', commit.hash === selectedCommit)
    const subject = element('span', 'subject', commit.subject)
    if (commit.refs) subject.prepend(...commit.refs.split(', ').map((ref) => element('span', 'ref', ref.replace(/^HEAD -> /, ''))))
    row.append(subject, element('span', 'author', commit.author), element('span', 'date', commit.date))
    row.title = `${commit.short}  ${commit.subject}`
    row.onclick = () => {
      selectedCommit = commit.hash
      commitList.focus()
      renderHistory()
      void showCommit()
    }
    return row
  })
  if (hasMore) rows.push(button('Show older commits', () => void loadHistory(true)))
  commitList.replaceChildren(...(rows.length ? rows : [element('div', 'git-empty', 'No commits.')]))
}

// Up and down go to the commit before and after.
function onCommitKey(event: KeyboardEvent) {
  const index = commits.findIndex((commit) => commit.hash === selectedCommit)
  const to = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: commits.length - 1 }[event.key]
  if (to === undefined) return
  event.preventDefault()
  const next = commits[Math.min(Math.max(to, 0), commits.length - 1)]
  if (!next || next.hash === selectedCommit) return
  selectedCommit = next.hash
  renderHistory()
  commitList.querySelector('.git-commit-row.selected')?.scrollIntoView({ block: 'nearest' })
  void showCommit()
}

async function showCommit() {
  const commit = commits.find((candidate) => candidate.hash === selectedCommit)
  if (!commit) return historyMain.replaceChildren()
  // Of a merge, what it changed for the branch it was merged into.
  const result = await git(['show', '--format=%B%x1e', '-M', '-m', '--first-parent', commit.hash])
  if (selectedCommit !== commit.hash) return
  const end = result.out.indexOf('\x1e')
  const message = result.out.slice(0, Math.max(end, 0)).trim()

  const head = element('div', 'git-commit-head')
  const copy = button(commit.short, () => {
    void navigator.clipboard.writeText(commit.hash)
    setStatus(`Copied ${commit.hash}`)
  }, 'Copy the full hash')
  const facts = element('div', 'facts')
  facts.append(copy, ` ${commit.author} · ${commit.date}`)
  head.append(element('pre', 'message', message), facts)
  historyMain.replaceChildren(head, filesOf(parseDiff(result.out.slice(end + 1))))
}

// The files of a diff, each one opening to its blocks.
function filesOf(files: FileDiff[]) {
  const list = element('div', 'git-changed')
  if (!files.length) list.append(element('div', 'git-empty', 'No files changed.'))
  for (const file of files) {
    const { added, removed } = countChanges(file.hunks)
    const row = element('div', 'git-changed-file')
    row.append(element('span', 'chevron'), element('span', 'path', file.rel), element('span', 'added', added ? `+${added}` : ''), element('span', 'removed', removed ? `-${removed}` : ''))
    const body = diffBody(file)
    const open = (isOpen: boolean) => {
      body.hidden = !isOpen
      row.querySelector('.chevron')!.innerHTML = isOpen ? icons.chevronDown : icons.chevronRight
    }
    // The file the history is of, or a few files: open right away.
    open(files.length <= 3 || (!!historyOf && absolute(file.rel).toLowerCase() === historyOf.toLowerCase()))
    row.onclick = () => open(body.hidden !== false)
    list.append(row, body)
  }
  return list
}

// ---- Stashes

interface Stash {
  ref: string
  message: string
  age: string
}

let stashes: Stash[] = []
let selectedStash: string | null = null

async function loadStashes() {
  const result = await git(['stash', 'list', '--format=%gd%x1f%s%x1f%cr'])
  stashes = result.out
    .split('\n')
    .map((line) => line.split('\x1f'))
    .filter((fields) => fields.length === 3)
    .map(([ref, message, age]) => ({ ref, message, age }))
  if (!stashes.some((stash) => stash.ref === selectedStash)) selectedStash = stashes[0]?.ref ?? null

  const rows = stashes.map((stash) => {
    const row = element('div', 'git-commit-row')
    row.classList.toggle('selected', stash.ref === selectedStash)
    row.append(element('span', 'subject', stash.message), element('span', 'date', stash.age))
    row.onclick = () => {
      selectedStash = stash.ref
      void loadStashes()
    }
    return row
  })
  stashList.replaceChildren(...(rows.length ? rows : [element('div', 'git-empty', 'Nothing is stashed.')]))

  const stash = stashes.find((candidate) => candidate.ref === selectedStash)
  if (!stash) return stashMain.replaceChildren()
  let shownDiff = await git(['stash', 'show', '-p', '--include-untracked', stash.ref])
  // An older git does not know that option.
  if (shownDiff.code !== 0) shownDiff = await git(['stash', 'show', '-p', stash.ref])
  if (selectedStash !== stash.ref) return

  const head = element('div', 'git-diff-head')
  head.append(
    element('span', 'path', stash.message),
    button('Apply', () => void useStash('apply', stash), 'Put the changes back and keep the stash', icons.pull),
    button('Pop', () => void useStash('pop', stash), 'Put the changes back and throw the stash away', icons.check),
    button('Drop...', () => void dropStash(stash), 'Throw the stash away', icons.trash)
  )
  stashMain.replaceChildren(head, filesOf(parseDiff(shownDiff.out)))
}

async function stashChanges() {
  if (!gitState()?.changes.length) return say('There is nothing to stash.', true)
  const message = await askText('What the stash is, to find it back by', '')
  if (message === null) return
  await changeFiles('Stashing', ['stash', 'push', '--include-untracked', ...(message.trim() ? ['-m', message.trim()] : [])], false)
  await loadStashes()
}

async function useStash(how: 'apply' | 'pop', stash: Stash) {
  await changeFiles(how === 'pop' ? 'Popping the stash' : 'Applying the stash', ['stash', how, stash.ref])
  await loadStashes()
}

async function dropStash(stash: Stash) {
  if (!(await confirmModal('Drop stash', `Throw away "${stash.message}"? The changes in it are gone for good.`, 'Drop'))) return
  const result = await git(['stash', 'drop', stash.ref])
  say(result.code === 0 ? '' : (result.err || result.out).trim(), result.code !== 0)
  await loadStashes()
}
