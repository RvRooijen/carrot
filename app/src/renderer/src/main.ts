import { initBuildRun } from './commands/buildRun'
import { initCanvas } from './canvas/canvas'
import { initRouter } from './canvas/router'
import { showExplorerMenu } from './commands/explorerMenu'
import { registerCompletion, registerSignatureHelp } from './commands/completion'
import { initHistory } from './commands/history'
import { registerHover } from './commands/hover'
import { registerSmartEnter } from './commands/smartEnter'
import { registerTypingTriggers } from './commands/typingTriggers'
import { registerTemplateTab } from './commands/templates'
import { registerKeybindings } from './commands/keybindings'
import { interceptCtrlClick, registerNavigation } from './commands/navigation'
import { initDocuments, openDocument, saveAll, tabClosed } from './documents'
import { initProblems } from './ui/problems'
import { initSidebar } from './ui/sidebar'
import { initMainMenu } from './ui/mainMenu'
import { showSettings } from './ui/settingsWindow'
import { endProgress, reportProgress } from './ui/progress'
import { initSplitters } from './ui/splitters'
import { dirtyPaths, initTabs } from './ui/tabs'
import { openLastWorkspace, openProject, saveTabs } from './workspace'
import { isPage, openPageById, toggleCanvas } from './pages'
import './symbolStatus'

// Entry point: connects the modules to each other, nothing else.

initDocuments({ onOpened: saveTabs })
initSidebar({ onOpen: (path, preview) => openDocument(path, undefined, preview), onContextMenu: showExplorerMenu })
initTabs({ onActivate: (path) => (isPage(path) ? openPageById(path) : openDocument(path)), onClose: tabClosed, onReorder: saveTabs })
initProblems((path, offset) => openDocument(path, offset))
initBuildRun()
initRouter()
initCanvas()
document.getElementById('canvas-toggle')!.onclick = () => toggleCanvas()
registerKeybindings()
initHistory()
registerHover()
registerCompletion()
registerSignatureHelp()
registerSmartEnter()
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
window.ide.onCloseRequested(dirtyPaths, saveAll)
openLastWorkspace()
