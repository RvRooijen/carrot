import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu } from 'electron'
import { build, run, stop, stopAll } from './processes'
import { startServer, type Server } from './server'
import { readSettings, updateSettings } from './settings'

let server: Server

function createWindow() {
  const window = new BrowserWindow({
    width: 1400,
    height: 900,
    backgroundColor: '#1e1e1e',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js')
    }
  })

  window.maximize()

  if (process.env.ELECTRON_RENDERER_URL) {
    window.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    window.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  // Replaces Electron's default menu, so Ctrl+R (reload) is free for the editor. DevTools stay on Ctrl+Shift+I.
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([{ label: 'View', submenu: [{ role: 'toggleDevTools' }] }])
  )

  server = startServer()

  ipcMain.handle('rpc', (_event, method: string, params: unknown) => server.request(method, params))

  ipcMain.handle('openFolder', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'] })
    return result.canceled ? null : result.filePaths[0]
  })

  ipcMain.handle('getLastWorkspace', () => readSettings().lastWorkspace ?? null)
  ipcMain.handle('setLastWorkspace', (_event, path: string) => updateSettings({ lastWorkspace: path }))

  ipcMain.handle('build', (event, path: string) => build(event.sender, path))
  ipcMain.handle('run', (event, projectPath: string) => run(event.sender, projectPath))
  ipcMain.handle('stop', (_event, kind: 'build' | 'run') => stop(kind))

  createWindow()
})

app.on('window-all-closed', () => {
  stopAll()
  server?.dispose()
  app.quit()
})
