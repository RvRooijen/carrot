import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu, screen, shell } from 'electron'
import { autoUpdater } from 'electron-updater'
import { dirname } from 'node:path'
import { git } from './git'
import { build, gitCommand, packages, run, runProfile, stop, stopAll, tryRunProfile } from './processes'
import { readProfiles, writeProfiles } from './runProfiles'
import { checkSdk, startServer, type Server } from './server'
import { readSettings, updateSettings } from './settings'
import type { PackageCommand, RunProfile } from '../shared/protocol'

// Installed, the windows have the icon of the exe.
const icon = app.isPackaged ? undefined : join(__dirname, '../../resources/icon.ico')

let server: Server
let mainWindow: BrowserWindow | null = null

function createWindow() {
  const window = (mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    icon,
    backgroundColor: '#1e1e1e',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // Its script also runs the windows that tabs were pulled into, which go on when this one is minimized.
      backgroundThrottling: false
    }
  }))

  window.maximize()

  confirmCloseWithUnsavedFiles(window)

  allowTabWindows(window)
  forwardSideButtons(window, window)

  // Without this an error in the window is only in its devtools.
  if (process.env.ELECTRON_RENDERER_URL) {
    window.webContents.on('console-message', ({ level, message, sourceId, lineNumber }) => {
      if (level === 'error') console.error(`[window] ${message.split('\n')[0]} (${sourceId.split('/').pop()}:${lineNumber})`)
    })
  }

  if (process.env.ELECTRON_RENDERER_URL) {
    window.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    window.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// The mouse's side buttons arrive as app commands on Windows and Linux, not as clicks in the page.
function forwardSideButtons(from: BrowserWindow, main: BrowserWindow) {
  from.on('app-command', (_event, command) => {
    if (command === 'browser-backward') main.webContents.send('navigate', 'back')
    if (command === 'browser-forward') main.webContents.send('navigate', 'forward')
  })
}

// The renderer opens a window for tabs that are pulled out of the main one (windows.ts). Nothing else opens windows.
function allowTabWindows(main: BrowserWindow) {
  const children = new Set<BrowserWindow>()

  main.webContents.setWindowOpenHandler(({ url }) =>
    url === 'about:blank'
      ? { action: 'allow', overrideBrowserWindowOptions: { icon, autoHideMenuBar: true, useContentSize: true, minWidth: 300, minHeight: 200, backgroundColor: '#1e1e1e' } }
      : { action: 'deny' }
  )
  main.webContents.on('did-create-window', (child) => {
    children.add(child)
    child.on('closed', () => children.delete(child))
    forwardSideButtons(child, main)

    // The monitor it was on last time can be gone.
    const bounds = child.getBounds()
    const { workArea } = screen.getDisplayMatching(bounds)
    const isVisible = bounds.x < workArea.x + workArea.width - 50 && bounds.x + bounds.width > workArea.x + 50 && bounds.y >= workArea.y - 10 && bounds.y < workArea.y + workArea.height - 50
    if (!isVisible) child.setPosition(workArea.x + 60, workArea.y + 60)
  })
  main.on('closed', () => {
    for (const child of children) child.destroy()
  })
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
  ipcMain.handle('packages', (event, command: PackageCommand) => packages(event.sender, command))
  ipcMain.handle('git', (_event, cwd: string, args: string[], input?: string, binary?: boolean) => git(cwd, args, input, binary))
  ipcMain.handle('gitCommand', (event, cwd: string, args: string[]) => gitCommand(event.sender, cwd, args))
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
  checkSdk()

  if (app.isPackaged) {
    // The appId from electron-builder.yml: ties the windows and notifications to the shortcut.
    app.setAppUserModelId('io.github.rvrooijen.carrot')
    // Downloads a newer release in the background and installs it when the app closes.
    autoUpdater.checkForUpdatesAndNotify().catch((error) => console.error(`[update] ${error.message}`))
  }
})

app.on('window-all-closed', () => {
  stopAll()
  server?.dispose()
  app.quit()
})
