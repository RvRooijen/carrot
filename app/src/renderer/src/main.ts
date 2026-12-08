import { initBuildRun } from './commands/buildRun'
import { showExplorerMenu } from './commands/explorerMenu'
import { registerCompletion, registerSignatureHelp } from './commands/completion'
import { registerCssClasses } from './commands/cssClasses'
import { registerHtmlElements } from './commands/htmlElements'
import { initHistory } from './commands/history'
import { registerGitGutter } from './commands/gitGutter'
import { registerHover } from './commands/hover'
import { registerTypingTriggers } from './commands/typingTriggers'
import { registerTemplateTab } from './commands/templates'
import { registerKeybindings } from './commands/keybindings'
import { interceptCtrlClick, registerNavigation } from './commands/navigation'
import { openDocument, saveAll } from './documents'
import { gitState, initGit, onGitChanged } from './git'
import { branchLabel, showBranchMenu } from './gitActions'
import { initGitTab, isGit, openGit } from './ui/gitTab'
import { isNuGet, openNuGet } from './ui/nugetTab'
import { activeFileChanged, initPreview, isPreview, openPreview } from './ui/previewTab'
import { initProblems } from './ui/problems'
import { initSidebar, markActive, markChanges } from './ui/sidebar'
import { initMainMenu } from './ui/mainMenu'
import { showSettings } from './ui/settingsWindow'
import { endProgress, reportProgress } from './ui/progress'
import { initSplitters } from './ui/splitters'
import { dirtyPaths, initTabs } from './ui/tabs'
import { openLastWorkspace, openProject, saveTabs } from './workspace'
import './symbolStatus'

// Entry point: connects the modules to each other, nothing else.

initSidebar({ onOpen: (path, preview) => openDocument(path, undefined, preview), onContextMenu: showExplorerMenu })
initTabs({
  onActivate: (path) => (isPreview(path) ? openPreview() : isNuGet(path) ? openNuGet() : isGit(path) ? openGit() : openDocument(path)),
  onChange: saveTabs,
  onFile: (path) => {
    markActive(path)
    activeFileChanged()
  }
})
initProblems((path, offset) => openDocument(path, offset))
initBuildRun()
registerKeybindings()
initHistory()
registerHover()
registerCompletion()
registerCssClasses()
registerHtmlElements()
registerSignatureHelp()
registerTypingTriggers()
registerTemplateTab()
registerNavigation()
interceptCtrlClick()

window.ide.onServerProgress((p) => (p.done ? endProgress(p.id) : reportProgress(p.id, p.label, p.fraction)))
initMainMenu([
  { label: 'Open project...', run: openProject },
  'separator',
  { label: 'Settings...', run: showSettings }
])
initSplitters()

// Git: the tab, the marks in the margin, the colors in the explorer, and the branch at the bottom.
initGit()
initGitTab()
registerGitGutter()
const branch = document.getElementById('git-branch') as HTMLButtonElement
branch.onclick = () => {
  const box = branch.getBoundingClientRect()
  void showBranchMenu(box.left, box.top - 4, [{ label: 'Open the Git tab', run: () => void openGit() }])
}
onGitChanged(() => {
  branch.hidden = !gitState()
  branch.textContent = branchLabel()
  markChanges(new Map(gitState()?.changes.map((change) => [change.path.toLowerCase(), change.kind])))
})
initPreview()
window.ide.onCloseRequested(dirtyPaths, saveAll)
openLastWorkspace()
