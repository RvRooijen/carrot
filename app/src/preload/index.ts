import { contextBridge, ipcRenderer } from 'electron'
import type { IdeBridge } from '../shared/protocol'

const bridge: IdeBridge = {
  rpc: (method, params) => ipcRenderer.invoke('rpc', method, params),
  openFolder: () => ipcRenderer.invoke('openFolder'),
  getLastWorkspace: () => ipcRenderer.invoke('getLastWorkspace'),
  setLastWorkspace: (path) => ipcRenderer.invoke('setLastWorkspace', path)
}

contextBridge.exposeInMainWorld('ide', bridge)
