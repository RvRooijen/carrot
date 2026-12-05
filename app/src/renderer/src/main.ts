import { initBuildRun } from './commands/buildRun'
import { initCanvas, toggleCanvas } from './canvas/canvas'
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
import { endProgress, reportProgress } from './ui/progress'
import { initSplitters } from './ui/splitters'
import { dirtyPaths, initTabs } from './ui/tabs'
import { openFolder, openLastWorkspace, saveTabs } from './workspace'
import './symbolStatus'

// Entry point: connects the modules to each other, nothing else.

initDocuments({ onOpened: saveTabs })
initSidebar({ onOpen: (path) => openDocument(path), onContextMenu: showExplorerMenu })
initTabs({ onActivate: (path) => openDocument(path), onClose: tabClosed, onReorder: saveTabs })
initProblems((path, offset) => openDocument(path, offset))
initBuildRun()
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
initMainMenu([{ label: 'Open folder...', run: openFolder }])
initSplitters()
window.ide.onCloseRequested(dirtyPaths, saveAll)
openLastWorkspace()
