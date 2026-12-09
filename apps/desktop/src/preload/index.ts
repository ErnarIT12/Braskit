import { contextBridge, ipcRenderer } from 'electron'
// Types only: a run-time import would bundle the whole contracts package, with its schema
// library, into a script that runs with extra privileges.
import type { BraskitBridge } from '@braskit/contracts'
import { IPC } from '../shared/ipc-channels.ts'
const bridge: BraskitBridge = {
  // Typed as the contracts' bridge version, so a new version fails type checking here.
  version: 1,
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
