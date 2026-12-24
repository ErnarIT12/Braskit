import type {
  BrowserWindow,
  Dialog,
  IpcMain,
  IpcMainInvokeEvent,
  WebContents,
  WebFrameMain,
} from 'electron'
import { IPC } from '../shared/ipc-channels.ts'
import type { FileStorage } from './client-storage.ts'
import type { PublicGitHub } from './public-github.ts'
import type { ServerManager } from './server-discovery.ts'
import { isAllowedNavigation, type WebTarget } from './window.ts'
export type GitHubDocument = {
  contents: WebContents
  frame: WebFrameMain
  epoch: object
  nonce: string
}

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
    github: { document(): GitHubDocument | undefined; service: PublicGitHub }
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

  function githubEpoch(event: IpcMainInvokeEvent, nonce: unknown) {
    const scope = deps.github.document()
    if (
      deps.target.kind !== 'app' ||
      !scope ||
      event.sender !== scope.contents ||
      event.senderFrame !== scope.frame ||
      nonce !== scope.nonce
    )
      return undefined
    const frame = URL.parse(scope.frame.url)
    return frame?.pathname === '/index.html' && !frame.search && !frame.hash
      ? scope.epoch
      : undefined
  }

  handle(IPC.githubRead, async (event, nonce, input) => {
    const epoch = githubEpoch(event, nonce)
    return epoch ? deps.github.service.read(epoch, input) : { kind: 'unavailable' }
  })
  handle(IPC.githubChecks, async (event, nonce, input) => {
    const epoch = githubEpoch(event, nonce)
    return epoch ? deps.github.service.readChecks(epoch, input) : { kind: 'unavailable' }
  })
  handle(IPC.githubCancel, async (event, nonce, requestId) => {
    const epoch = githubEpoch(event, nonce)
    if (epoch) deps.github.service.cancel(epoch, requestId)
  })
  handle(IPC.githubClear, async (event, nonce) => {
    const epoch = githubEpoch(event, nonce)
    if (epoch) deps.github.service.clear(epoch)
  })
}
