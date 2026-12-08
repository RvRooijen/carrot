import { runPackages } from '../commands/buildRun'
import { openPage } from '../documents'
import { rpc } from '../rpc'
import { reloadWorkspace } from '../workspace'
import { icons } from './icons'
import { addSplitter } from './splitters'
import { setStatus } from './status'
import { addPage, isPageShown, type Page } from './tabs'
import type { InstalledPackage, PackageCommand, PackageSearchResult, ProjectInfo, WorkspaceInfo } from '../../../shared/protocol'

// A tab with the NuGet packages of the solution. Without something to search for it lists what the projects have, with
// the newer version there is of each; with it, what nuget.org has. A package on the right is installed in, updated in or
// removed from each project by `dotnet`, with its output in the Build panel, after which the solution is loaded again.
// Restore does `dotnet restore`.

const nugetId = 'ide:nuget'
const allProjects = ''

const pane = document.createElement('div')
pane.id = 'nuget'
pane.innerHTML = `
  <div class="nuget-bar">
    <select class="project" title="The projects to show packages of"></select>
    <input class="query" type="search" placeholder="Search nuget.org" spellcheck="false" />
    <label title="Also versions that are not final"><input class="prerelease" type="checkbox" /> Prerelease</label>
    <button class="restore" title="Download the packages of the chosen projects (dotnet restore)">Restore</button>
    <button class="refresh" title="Read the projects and nuget.org again">Refresh</button>
  </div>
  <div class="nuget-body">
    <div class="nuget-list"></div>
    <div class="splitter vertical"></div>
    <div class="nuget-detail"></div>
  </div>`

const projectPicker = pane.querySelector<HTMLSelectElement>('.project')!
const queryInput = pane.querySelector<HTMLInputElement>('.query')!
const prereleaseBox = pane.querySelector<HTMLInputElement>('.prerelease')!
const restoreButton = pane.querySelector<HTMLButtonElement>('.restore')!
const refreshButton = pane.querySelector<HTMLButtonElement>('.refresh')!
const list = pane.querySelector<HTMLElement>('.nuget-list')!
const detail = pane.querySelector<HTMLElement>('.nuget-detail')!

const tab: Page = {
  title: 'NuGet',
  icon: icons.package,
  element: pane,
  onShow: () => refresh(),
  onClose: () => {}
}

let projects: ProjectInfo[] = []
// The .sln, .slnx or .csproj that is open.
let solutionPath: string | null = null
let installed: InstalledPackage[] = []
// The newest version on nuget.org by the name of the package in lower case.
let latest = new Map<string, string>()
let results: PackageSearchResult[] = []
let selected: string | null = null
// The versions of the package on the right, newest first, and the one that is chosen.
let versions: string[] = []
let version: string | null = null
let busy = false
let searchTimer: number | undefined
let request = 0

addSplitter({ handle: pane.querySelector<HTMLElement>('.splitter')!, target: detail, axis: 'x', direction: -1, min: 220, max: () => pane.clientWidth - 240, key: 'size:nuget-detail' })
projectPicker.onchange = () => render()
prereleaseBox.onchange = () => search()
refreshButton.onclick = () => refresh()
restoreButton.onclick = () => restorePackages(projectPicker.value || solutionPath)
queryInput.oninput = () => {
  window.clearTimeout(searchTimer)
  searchTimer = window.setTimeout(search, 300)
}

export function isNuGet(id: string) {
  return id === nugetId
}

// For tabs that come back after a restart.
export function nugetPage(id: string) {
  return id === nugetId ? tab : null
}

// path: the project to show the packages of, or the solution for all of them.
export async function openNuGet(projectPath?: string) {
  addPage(nugetId, tab)
  if (projectPath !== undefined) projectPicker.value = projects.some((project) => project.filePath === projectPath) ? projectPath : allProjects
  await openPage(nugetId)
  if (projectPath !== undefined) render()
  queryInput.focus()
}

// path: a project or the solution.
async function restorePackages(path: string | null) {
  if (!path) return
  await run('Restore', `Restoring ${path.split(/[\\/]/).pop()}`, { kind: 'restore', path })
}

export function workspaceChanged(workspace: WorkspaceInfo) {
  const chosen = projectPicker.value
  projects = workspace.projects
  solutionPath = workspace.path
  projectPicker.replaceChildren(new Option('All projects', allProjects), ...projects.map((project) => new Option(project.name, project.filePath)))
  projectPicker.value = projects.some((project) => project.filePath === chosen) ? chosen : allProjects
  if (isPageShown(nugetId)) refresh()
}

async function refresh() {
  const current = ++request
  try {
    installed = await rpc('getInstalledPackages', {})
  } catch (error) {
    setStatus(String(error))
  }
  if (current !== request) return
  render()

  const known = installed.filter((item) => item.version).map(({ id, version }) => ({ id, version }))
  try {
    const found = await rpc('getLatestPackageVersions', { packages: known })
    if (current !== request) return
    latest = new Map(found.map((item) => [item.id.toLowerCase(), item.version]))
    render()
  } catch {
    // Without nuget.org there is still what is installed.
  }
}

async function search() {
  const query = queryInput.value.trim()
  const current = ++request
  if (!query) {
    results = []
    return render()
  }
  try {
    const found = await rpc('searchPackages', { query, prerelease: prereleaseBox.checked })
    if (current !== request) return
    results = found
    render()
  } catch (error) {
    if (current !== request) return
    results = []
    render()
    list.replaceChildren(note(`nuget.org could not be searched: ${error instanceof Error ? error.message : String(error)}`))
  }
}

function shownProjects() {
  return projects.filter((project) => projectPicker.value === allProjects || project.filePath === projectPicker.value)
}

function shownInstalled() {
  const paths = new Set(shownProjects().map((project) => project.filePath.toLowerCase()))
  return installed.filter((item) => paths.has(item.projectPath.toLowerCase()))
}

function installedOf(id: string) {
  return shownInstalled().filter((item) => item.id.toLowerCase() === id.toLowerCase())
}

function hasUpdate(item: InstalledPackage) {
  const newest = latest.get(item.id.toLowerCase())
  return !!newest && !!item.version && !/[$*\[(]/.test(item.version) && newest.toLowerCase() !== item.version.toLowerCase()
}

function render() {
  const searching = queryInput.value.trim() !== ''
  const rows = searching ? results.map(resultRow) : installedRows()
  const empty = searching ? 'Nothing found on nuget.org.' : projects.length ? 'These projects have no packages. Search nuget.org to add one.' : 'Open a project to see its packages.'
  list.replaceChildren(...(rows.length ? rows : [note(empty)]))
  renderDetail()
}

function note(text: string) {
  const element = document.createElement('div')
  element.className = 'nuget-note'
  element.textContent = text
  return element
}

function installedRows() {
  const byId = new Map<string, InstalledPackage[]>()
  for (const item of shownInstalled()) byId.set(item.id.toLowerCase(), [...(byId.get(item.id.toLowerCase()) ?? []), item])
  return [...byId.values()].map((items) => {
    const used = [...new Set(items.map((item) => item.version || '?'))].join(', ')
    const newest = items.some(hasUpdate) ? latest.get(items[0].id.toLowerCase())! : null
    const where = items.length === projects.length && projects.length > 1 ? 'all projects' : items.map((item) => item.project).join(', ')
    return row(items[0].id, used, newest, where)
  })
}

function resultRow(result: PackageSearchResult) {
  const own = installedOf(result.id)
  const used = own.length ? [...new Set(own.map((item) => item.version || '?'))].join(', ') : result.version
  const about = [own.length ? 'installed' : '', result.authors, result.totalDownloads ? `${compact(result.totalDownloads)} downloads` : ''].filter(Boolean).join(' · ')
  const element = row(result.id, used, own.some(hasUpdate) ? result.version : null, about)
  if (result.description) element.title = result.description
  return element
}

function row(id: string, used: string, newest: string | null, about: string) {
  const element = document.createElement('div')
  element.className = 'nuget-row'
  element.classList.toggle('selected', selected?.toLowerCase() === id.toLowerCase())
  element.innerHTML = `<span class="id"></span><span class="version"></span><span class="update"></span><span class="about"></span>`
  element.querySelector('.id')!.textContent = id
  element.querySelector('.version')!.textContent = used
  element.querySelector('.update')!.textContent = newest ? `→ ${newest}` : ''
  element.querySelector('.about')!.textContent = about
  element.onclick = () => select(id)
  return element
}

function compact(count: number) {
  return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(count)
}

async function select(id: string) {
  selected = id
  versions = []
  version = null
  render()
  try {
    const found = await rpc('getPackageVersions', { id })
    if (selected !== id) return
    versions = found
  } catch {
    // The versions that are known without it are still there to choose from.
  }
  renderDetail()
}

function renderDetail() {
  if (!selected) return detail.replaceChildren(note('Choose a package to install, update or remove it.'))
  const id = selected
  const result = results.find((candidate) => candidate.id.toLowerCase() === id.toLowerCase())
  const own = installedOf(id)

  // The ones that are in use are there to choose too when nuget.org does not have the package.
  const choices = [...new Set([...versions, ...own.map((item) => item.version).filter(Boolean), ...(result ? [result.version] : [])])]
  const shown = prereleaseBox.checked ? choices : choices.filter((choice) => !choice.includes('-') || own.some((item) => item.version === choice))
  if (!version || !shown.includes(version)) version = shown[0] ?? null

  const title = document.createElement('div')
  title.className = 'title'
  title.textContent = id
  const about = document.createElement('div')
  about.className = 'about'
  about.textContent = result?.description ?? ''
  const facts = document.createElement('div')
  facts.className = 'facts'
  facts.textContent = result ? [result.authors, result.totalDownloads ? `${compact(result.totalDownloads)} downloads` : ''].filter(Boolean).join(' · ') : ''
  if (result?.projectUrl && /^https?:\/\//i.test(result.projectUrl)) {
    const link = document.createElement('a')
    link.textContent = 'Project site'
    link.href = result.projectUrl
    link.onclick = (event) => {
      event.preventDefault()
      window.ide.openExternal(result.projectUrl)
    }
    facts.append(facts.textContent ? ' · ' : '', link)
  }

  const picker = document.createElement('select')
  picker.replaceChildren(...shown.map((choice) => new Option(choice, choice)))
  picker.value = version ?? ''
  picker.disabled = busy || shown.length === 0
  picker.onchange = () => {
    version = picker.value
    renderDetail()
  }
  const versionLine = document.createElement('label')
  versionLine.className = 'version'
  versionLine.append('Version ', picker)

  const rows = shownProjects().map((project) => {
    const item = own.find((candidate) => candidate.projectPath.toLowerCase() === project.filePath.toLowerCase())
    const line = document.createElement('div')
    line.className = 'project-row'
    const name = document.createElement('span')
    name.className = 'name'
    name.textContent = project.name
    const has = document.createElement('span')
    has.className = 'has'
    has.textContent = item ? `${item.version || '?'}${item.central ? ' (central)' : ''}` : ''
    line.append(name, has)

    const isSame = !!item && !!version && item.version.toLowerCase() === version.toLowerCase()
    const install = button(item ? `Change to ${version ?? ''}` : `Install ${version ?? ''}`, () => run('Install', `Installing ${id} in ${project.name}`, { kind: 'install', projectPath: project.filePath, id, version }))
    install.disabled = busy || !version || isSame
    line.append(install)
    if (item) {
      const remove = button('Remove', () => run('Remove', `Removing ${id} from ${project.name}`, { kind: 'remove', projectPath: project.filePath, id }))
      remove.disabled = busy
      line.append(remove)
    }
    return line
  })

  detail.replaceChildren(title, about, facts, versionLine, ...rows)
}

function button(text: string, onClick: () => void) {
  const element = document.createElement('button')
  element.textContent = text
  element.onclick = onClick
  return element
}

async function run(name: string, label: string, command: PackageCommand) {
  if (busy) return
  busy = true
  restoreButton.disabled = true
  renderDetail()
  try {
    const code = await runPackages(name, label, command)
    if (code === 0) {
      setStatus(`${label}: done, loading the solution again...`)
      // The project files changed, so Roslyn has to read them again. That also reads the packages again.
      await reloadWorkspace()
      setStatus(`${label}: done`)
    }
  } catch (error) {
    setStatus(String(error))
  } finally {
    busy = false
    restoreButton.disabled = false
    renderDetail()
  }
}
