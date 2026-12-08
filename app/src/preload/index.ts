import { contextBridge, ipcRenderer } from 'electron'
import type { IdeBridge } from '../shared/protocol'

const bridge: IdeBridge = {
  rpc: (method, params) => ipcRenderer.invoke('rpc', method, params),
  openProject: () => ipcRenderer.invoke('openProject'),
  getLastWorkspace: () => ipcRenderer.invoke('getLastWorkspace'),
  setLastWorkspace: (path) => ipcRenderer.invoke('setLastWorkspace', path),
  readPreferences: () => ipcRenderer.sendSync('readPreferences'),
  writePreferences: (preferences) => ipcRenderer.invoke('writePreferences', preferences),
  showInFolder: (path) => ipcRenderer.invoke('showInFolder', path),
  openExternal: (url) => ipcRenderer.invoke('openExternal', url),
  build: (path) => ipcRenderer.invoke('build', path),
  packages: (command) => ipcRenderer.invoke('packages', command),
  git: (cwd, args, input, binary) => ipcRenderer.invoke('git', cwd, args, input, binary),
  gitCommand: (cwd, args) => ipcRenderer.invoke('gitCommand', cwd, args),
  run: (projectPath) => ipcRenderer.invoke('run', projectPath),
  stop: (kind) => ipcRenderer.invoke('stop', kind),
  readProfiles: (solutionPath) => ipcRenderer.invoke('readProfiles', solutionPath),
  writeProfiles: (solutionPath, profiles) => ipcRenderer.invoke('writeProfiles', solutionPath, profiles),
  runProfile: (solutionPath, name) => ipcRenderer.invoke('runProfile', solutionPath, name),
  tryRunProfile: (solutionPath, profile) => ipcRenderer.invoke('tryRunProfile', solutionPath, profile),
  onProcessOutput: (listener) => ipcRenderer.on('process:output', (_event, kind, text) => listener(kind, text)),
  onProcessExit: (listener) => ipcRenderer.on('process:exit', (_event, kind, code) => listener(kind, code)),
  onServerProgress: (listener) => ipcRenderer.on('server:progress', (_event, progress) => listener(progress)),
  onNavigate: (listener) => ipcRenderer.on('navigate', (_event, direction) => listener(direction)),
  onCloseRequested: (dirtyPaths, saveAll) => {
    ipcRenderer.on('app:query-dirty', () => ipcRenderer.send('app:dirty', dirtyPaths()))
    ipcRenderer.on('app:save-all', async () => {
      await saveAll()
      ipcRenderer.send('app:saved')
    })
  }
}

contextBridge.exposeInMainWorld('ide', bridge)
