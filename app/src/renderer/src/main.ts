import { initBuildRun } from './commands/buildRun'
import { showExplorerMenu } from './commands/explorerMenu'
import { initHistory } from './commands/history'
import { registerSemanticColors } from './commands/semanticColors'
import { registerKeybindings } from './commands/keybindings'
import { registerNavigation } from './commands/navigation'
import { initDocuments, openDocument, tabClosed } from './documents'
import { initProblems } from './ui/problems'
import { initSidebar } from './ui/sidebar'
import { initMainMenu } from './ui/mainMenu'
import { endProgress, reportProgress } from './ui/progress'
import { initSplitters } from './ui/splitters'
import { initTabs } from './ui/tabs'
import { openFolder, openLastWorkspace, saveTabs } from './workspace'
import './symbolStatus'

// Entry point: connects the modules to each other, nothing else.

initDocuments({ onOpened: saveTabs })
initSidebar({ onOpen: (path) => openDocument(path), onContextMenu: showExplorerMenu })
initTabs({ onActivate: (path) => openDocument(path), onClose: tabClosed, onReorder: saveTabs })
initProblems((path, offset) => openDocument(path, offset))
initBuildRun()
registerKeybindings()
initHistory()
registerSemanticColors()
registerNavigation()

window.ide.onServerProgress((p) => (p.done ? endProgress(p.id) : reportProgress(p.id, p.label, p.fraction)))
initMainMenu([{ label: 'Open folder...', run: openFolder }])
initSplitters()
openLastWorkspace()
