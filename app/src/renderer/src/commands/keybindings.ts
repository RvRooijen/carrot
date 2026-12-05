import { closeActive, openDocument, saveActive, saveAll } from '../documents'
import { editor, monaco } from '../editor'
import { rpc } from '../rpc'
import { toggle } from '../ui/bottomPanel'
import { toggleCanvas } from '../canvas/canvas'
import { toggleProblems } from '../ui/problems'
import { showSearch } from '../ui/searchPopup'
import { showFind } from '../ui/findPopup'
import { setStatus } from '../ui/status'
import { build, run, stop } from './buildRun'
import { extractMethod, rename, safeDelete, showGenerate, showSymbolActions } from './codeActions'
import { back, forward } from './history'
import { findUsages, goToDefinition } from './navigation'
import { redo, undo } from './operations'

export function registerKeybindings() {
  const { KeyMod, KeyCode } = monaco

  editor.addAction({ id: 'ide.save', label: 'Save', keybindings: [KeyMod.CtrlCmd | KeyCode.KeyS], run: saveActive })
  editor.addAction({
    id: 'ide.saveAll',
    label: 'Save all',
    keybindings: [KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyS],
    run: async () => {
      await saveAll()
      setStatus('Saved all files')
    }
  })
  editor.addAction({ id: 'ide.closeTab', label: 'Close tab', keybindings: [KeyMod.CtrlCmd | KeyCode.F4], run: closeActive })
  editor.addAction({ id: 'ide.actions', label: 'Symbol actions', keybindings: [KeyMod.Alt | KeyCode.Enter], run: showSymbolActions })
  editor.addAction({ id: 'ide.generate', label: 'Generate', keybindings: [KeyMod.Alt | KeyCode.Insert], run: showGenerate })
  editor.addAction({ id: 'ide.undo', label: 'Undo', keybindings: [KeyMod.CtrlCmd | KeyCode.KeyZ], run: undo })
  editor.addAction({
    id: 'ide.redo',
    label: 'Redo',
    keybindings: [KeyMod.CtrlCmd | KeyCode.KeyY, KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyZ],
    run: redo
  })
  editor.addAction({
    id: 'ide.rename',
    label: 'Rename',
    keybindings: [KeyMod.chord(KeyMod.CtrlCmd | KeyCode.KeyR, KeyCode.KeyR), KeyMod.chord(KeyMod.CtrlCmd | KeyCode.KeyR, KeyMod.CtrlCmd | KeyCode.KeyR)],
    run: rename
  })
  editor.addAction({
    id: 'ide.extractMethod',
    label: 'Extract method',
    keybindings: [KeyMod.chord(KeyMod.CtrlCmd | KeyCode.KeyR, KeyCode.KeyM), KeyMod.chord(KeyMod.CtrlCmd | KeyCode.KeyR, KeyMod.CtrlCmd | KeyCode.KeyM)],
    run: extractMethod
  })
  editor.addAction({
    id: 'ide.safeDelete',
    label: 'Safe delete',
    keybindings: [KeyMod.chord(KeyMod.CtrlCmd | KeyCode.KeyR, KeyCode.KeyD), KeyMod.chord(KeyMod.CtrlCmd | KeyCode.KeyR, KeyMod.CtrlCmd | KeyCode.KeyD)],
    run: safeDelete
  })
  editor.addAction({ id: 'ide.goToDefinition', label: 'Go to definition', keybindings: [KeyCode.F12], run: goToDefinition })
  editor.addAction({ id: 'ide.findUsages', label: 'Find usages', keybindings: [KeyMod.Shift | KeyCode.F12], run: findUsages })

  // Captured on window so these also work when the editor does not have focus.
  const global: { matches: (e: KeyboardEvent) => boolean; run: () => void }[] = [
    { matches: (e) => e.altKey && !e.ctrlKey && !e.shiftKey && e.key === '6', run: toggleProblems },
    {
      matches: (e) => e.ctrlKey && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f',
      run: () => showFind(selectedOrWord(), (match) => openDocument(match.path, match.offset))
    },
    { matches: (e) => e.ctrlKey && !e.shiftKey && !e.altKey && (e.code === 'Minus' || e.code === 'NumpadSubtract'), run: back },
    { matches: (e) => e.ctrlKey && e.shiftKey && !e.altKey && (e.code === 'Minus' || e.code === 'NumpadSubtract'), run: forward },
    { matches: (e) => e.altKey && !e.ctrlKey && !e.shiftKey && e.key === '4', run: () => toggle('run') },
    { matches: (e) => e.altKey && !e.ctrlKey && !e.shiftKey && e.key === '5', run: () => toggleCanvas() },
    { matches: (e) => e.ctrlKey && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b', run: build },
    { matches: (e) => e.shiftKey && !e.ctrlKey && !e.altKey && e.key === 'F10', run: run },
    { matches: (e) => e.ctrlKey && !e.shiftKey && !e.altKey && e.key === 'F2', run: stop },
    {
      matches: (e) => e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 't',
      run: () =>
        showSearch({
          search: (query) => rpc('search', { query }),
          onChoose: (result, line) =>
            openDocument(result.path, line !== undefined ? { line, column: 1 } : result.kind === 'file' ? undefined : result.offset)
        })
    }
  ]

  window.addEventListener(
    'keydown',
    (e) => {
      const binding = global.find((b) => b.matches(e))
      if (!binding) return
      e.preventDefault()
      e.stopPropagation()
      binding.run()
    },
    true
  )
}

// What to search for to start with: the selection if it is on one line, else the word at the cursor.
function selectedOrWord() {
  const model = editor.getModel()
  const selection = editor.getSelection()
  if (!model || !selection) return ''
  if (!selection.isEmpty() && selection.startLineNumber === selection.endLineNumber) return model.getValueInRange(selection)
  return model.getWordAtPosition(selection.getPosition())?.word ?? ''
}
