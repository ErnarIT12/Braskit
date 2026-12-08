import { contextBridge, ipcRenderer } from 'electron'
import { BRIDGE_VERSION, type BraskitBridge } from '@braskit/contracts'
import { IPC } from '../shared/ipc-channels.ts'
const bridge: BraskitBridge = {
  version: BRIDGE_VERSION,
  platform:
    process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux',
  connection: (options) => ipcRenderer.invoke(IPC.connection, options),
  storage: {
    get: (key) => ipcRenderer.invoke(IPC.storageGet, key),
    set: (key, value) => ipcRenderer.invoke(IPC.storageSet, key, value),
  },
  dialog: { pickFolder: () => ipcRenderer.invoke(IPC.pickFolder) },
}
contextBridge.exposeInMainWorld('braskit', bridge)
