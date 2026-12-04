import { initBuildRun } from './commands/buildRun'
import { registerKeybindings } from './commands/keybindings'
import { initDocuments, openDocument, tabClosed } from './documents'
import { initProblems } from './ui/problems'
import { initTabs } from './ui/tabs'
import { openFolder, openLastWorkspace, saveTabs } from './workspace'
import './symbolStatus'

// Entry point: connects the modules to each other, nothing else.

initDocuments({ onOpened: saveTabs })
initTabs({ onActivate: (path) => openDocument(path), onClose: tabClosed })
initProblems((path, offset) => openDocument(path, offset))
initBuildRun()
registerKeybindings()

document.getElementById('open-folder')!.onclick = openFolder
openLastWorkspace()
