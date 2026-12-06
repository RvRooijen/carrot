import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron'
import { dirname } from 'node:path'
import { build, run, runProfile, setViewHooks, stop, stopAll, tryRunProfile } from './processes'
import { readProfiles, writeProfiles } from './runProfiles'
import { startServer, type Server } from './server'
import { readSettings, updateSettings } from './settings'
import type { RunPreparation, RunProfile } from '../shared/protocol'

let server: Server
let mainWindow: BrowserWindow | null = null

function createWindow() {
  const window = (mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    backgroundColor: '#1e1e1e',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js')
    }
  }))

  window.maximize()

  confirmCloseWithUnsavedFiles(window)

  // The mouse's side buttons arrive as app commands on Windows and Linux, not as clicks in the page.
  window.on('app-command', (_event, command) => {
    if (command === 'browser-backward') window.webContents.send('navigate', 'back')
    if (command === 'browser-forward') window.webContents.send('navigate', 'forward')
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    window.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    window.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// Closing with files that have unsaved changes asks first: save them, close without saving, or stay.
function confirmCloseWithUnsavedFiles(window: BrowserWindow) {
  let closing = false
  const ask = <T>(question: string, answer: string) =>
    new Promise<T>((resolve) => {
      ipcMain.once(answer, (_event, value: T) => resolve(value))
      window.webContents.send(question)
    })

  window.on('close', async (event) => {
    if (closing) return
    event.preventDefault()

    const dirty = await ask<string[]>('app:query-dirty', 'app:dirty')
    if (dirty.length > 0) {
      const names = dirty.map((p) => p.split(/[\\/]/).pop()).join('\n')
      const { response } = await dialog.showMessageBox(window, {
        type: 'warning',
        message: dirty.length === 1 ? '1 file has unsaved changes' : `${dirty.length} files have unsaved changes`,
        detail: names,
        buttons: ['Save', "Don't save", 'Cancel'],
        defaultId: 0,
        cancelId: 2,
        noLink: true
      })
      if (response === 2) return
      if (response === 0) await ask<void>('app:save-all', 'app:saved')
    }

    closing = true
    window.close()
  })
}

app.whenReady().then(() => {
  // Replaces Electron's default menu, so Ctrl+R (reload) is free for the editor. DevTools stay on Ctrl+Shift+I.
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([{ label: 'View', submenu: [{ role: 'toggleDevTools' }] }])
  )

  server = startServer((method, params) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(`server:${method}`, params)
  })

  ipcMain.handle('rpc', (_event, method: string, params: unknown) => server.request(method, params))

  setViewHooks({
    hasViews: () => server.request('hasViews', {}) as Promise<boolean>,
    prepare: (projectPath) => server.request('prepareRun', { projectPath }) as Promise<RunPreparation>
  })

  ipcMain.handle('openProject', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'Solution or project', extensions: ['slnx', 'sln', 'csproj'] }]
    })
    return result.canceled ? null : result.filePaths[0]
  })

  ipcMain.handle('showInFolder', (_event, path: string) => shell.showItemInFolder(path))
  ipcMain.handle('openExternal', (_event, url: string) => {
    if (/^https?:\/\//i.test(url)) return shell.openExternal(url)
  })
  ipcMain.handle('getLastWorkspace', () => readSettings().lastWorkspace ?? null)
  ipcMain.handle('setLastWorkspace', (_event, path: string) => updateSettings({ lastWorkspace: path }))
  // Synchronous: the renderer needs them before it builds the editor.
  ipcMain.on('readPreferences', (event) => (event.returnValue = readSettings().preferences ?? {}))
  ipcMain.handle('writePreferences', (_event, preferences: unknown) => updateSettings({ preferences }))

  ipcMain.handle('build', (event, path: string) => build(event.sender, path))
  ipcMain.handle('run', (event, projectPath: string) => run(event.sender, projectPath))
  ipcMain.handle('stop', (_event, kind: 'build' | 'run') => stop(kind))
  ipcMain.handle('readProfiles', (_event, solutionPath: string) => readProfiles(solutionPath))
  ipcMain.handle('writeProfiles', (_event, solutionPath: string, profiles) => writeProfiles(solutionPath, profiles))
  // Runs the profile as it is saved, not as the window describes it.
  ipcMain.handle('runProfile', (event, solutionPath: string, name: string) => {
    const profile = readProfiles(solutionPath).profiles.find((p) => p.name === name)
    if (!profile) throw new Error(`No run profile named ${name}`)
    runProfile(event.sender, dirname(solutionPath), profile)
  })
  ipcMain.handle('tryRunProfile', (event, solutionPath: string, profile: RunProfile) => tryRunProfile(event.sender, dirname(solutionPath), profile))

  createWindow()
})

app.on('window-all-closed', () => {
  stopAll()
  server?.dispose()
  app.quit()
})
