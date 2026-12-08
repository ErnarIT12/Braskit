import type { BrowserWindow, Dialog, IpcMain, IpcMainInvokeEvent } from 'electron'
import { IPC } from '../shared/ipc-channels.ts'
import type { FileStorage } from './client-storage.ts'
import type { ServerManager } from './server-discovery.ts'
import { isAllowedNavigation, type WebTarget } from './window.ts'
export type SenderLike = { senderFrame: { url: string } | null; sender: { mainFrame: unknown } }
export function isTrustedSender(event: SenderLike, target: WebTarget): boolean {
  const frame = event.senderFrame
  return !!frame && frame === event.sender.mainFrame && isAllowedNavigation(target, frame.url)
}
export function createFolderPicker(deps: {
  BrowserWindow: Pick<typeof BrowserWindow, 'fromWebContents'>
  dialog: Pick<Dialog, 'showOpenDialog'>
}): (event: IpcMainInvokeEvent) => Promise<string | null> {
  return async (event) => {
    // Looked up per call: a window can be closed and created again while the app keeps running.
    const owner = deps.BrowserWindow.fromWebContents(event.sender)
    const options = { properties: ['openDirectory' as const] }
    const result = await (owner
      ? deps.dialog.showOpenDialog(owner, options)
      : deps.dialog.showOpenDialog(options))
    return result.canceled ? null : (result.filePaths[0] ?? null)
  }
}
export function registerIpc(
  ipcMain: Pick<IpcMain, 'handle'>,
  deps: {
    target: WebTarget
    servers: ServerManager
    storage: FileStorage
    pickFolder(event: IpcMainInvokeEvent): Promise<string | null>
  },
): void {
  function handle(
    channel: string,
    fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>,
  ) {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      if (!isTrustedSender(event, deps.target)) throw Error('Untrusted sender')
      return fn(event, ...args)
    })
  }
  function key(value: unknown) {
    if (typeof value !== 'string') throw Error('Invalid storage key')
    return value
  }
  handle(IPC.connection, (_event, options) =>
    deps.servers.ensure({
      refresh:
        !!options &&
        typeof options === 'object' &&
        'refresh' in options &&
        options.refresh === true,
    }),
  )
  handle(IPC.storageGet, (_event, k) => deps.storage.get(key(k)))
  handle(IPC.storageSet, (_event, k, v) => deps.storage.set(key(k), v))
  handle(IPC.pickFolder, deps.pickFolder)
}
