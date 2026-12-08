import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import type { BraskitBridge } from '@braskit/contracts'
import { IPC } from '../shared/ipc-channels.ts'
import { isAllowedNavigation, type WebTarget } from './window.ts'
export type SenderLike = { senderFrame: { url: string } | null; sender: { mainFrame: unknown } }
export function isTrustedSender(event: SenderLike, target: WebTarget): boolean {
  const frame = event.senderFrame
  return !!frame && frame === event.sender.mainFrame && isAllowedNavigation(target, frame.url)
}
export function registerIpc(
  ipcMain: Pick<IpcMain, 'handle'>,
  deps: {
    target: WebTarget
    servers: { ensure: BraskitBridge['connection'] }
    storage: BraskitBridge['storage']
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
