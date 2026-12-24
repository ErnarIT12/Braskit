import type { GitHubReadResult, GitHubChecksResult } from '@braskit/contracts'
import type { Dialog, IpcMain, IpcMainInvokeEvent } from 'electron'
import { expect, test, vi } from 'vitest'
import { IPC } from '../shared/ipc-channels.ts'
import { createFolderPicker, isTrustedSender, registerIpc, type GitHubDocument } from './ipc.ts'
const app = { kind: 'app', distDir: '' } as const
const dev = { kind: 'url', url: 'http://127.0.0.1:5173' } as const
test.each([
  [app, 'braskit://app/index.html', true],
  [app, 'file:///x', false],
  [app, 'braskit://evil/', false],
  [app, 'https://evil.example', false],
  [dev, dev.url, true],
  [dev, 'http://127.0.0.1:5174', false],
] as const)('checks main frame origin %s %s', (target, url, expected) => {
  const frame = { url }
  expect(isTrustedSender({ senderFrame: frame, sender: { mainFrame: frame } }, target)).toBe(
    expected,
  )
  expect(isTrustedSender({ senderFrame: null, sender: { mainFrame: frame } }, target)).toBe(false)
  expect(isTrustedSender({ senderFrame: { url }, sender: { mainFrame: frame } }, target)).toBe(
    false,
  )
})

function invokeEvent(url: string): IpcMainInvokeEvent {
  const frame = { url }
  return { senderFrame: frame, sender: { mainFrame: frame } } as unknown as IpcMainInvokeEvent
}

function fakeDialogs(result: { canceled: boolean; filePaths: string[] }) {
  const showOpenDialog = vi.fn(async (..._args: unknown[]) => result)
  const fromWebContents = vi.fn((_sender: unknown): unknown => null)
  const pickFolder = createFolderPicker({
    BrowserWindow: { fromWebContents } as unknown as Parameters<
      typeof createFolderPicker
    >[0]['BrowserWindow'],
    dialog: { showOpenDialog } as unknown as Pick<Dialog, 'showOpenDialog'>,
  })
  return { pickFolder, showOpenDialog, fromWebContents }
}

test('opens a directory dialog on the window that asked, looked up on every call', async () => {
  const folder = 'C:\\Projects\\demo'
  const dialogs = fakeDialogs({ canceled: false, filePaths: [folder] })
  const event = invokeEvent('braskit://app/index.html')
  for (const owner of [{ id: 1 }, { id: 2 }]) {
    dialogs.fromWebContents.mockReturnValueOnce(owner)
    await expect(dialogs.pickFolder(event)).resolves.toBe(folder)
    expect(dialogs.fromWebContents).toHaveBeenLastCalledWith(event.sender)
    expect(dialogs.showOpenDialog).toHaveBeenLastCalledWith(owner, {
      properties: ['openDirectory'],
    })
  }
})

test('still opens the dialog when the sender has no window', async () => {
  const dialogs = fakeDialogs({ canceled: false, filePaths: ['/projects/demo'] })
  await expect(dialogs.pickFolder(invokeEvent('braskit://app/'))).resolves.toBe('/projects/demo')
  expect(dialogs.showOpenDialog).toHaveBeenCalledWith({ properties: ['openDirectory'] })
})

test.each([
  { canceled: true, filePaths: [] },
  { canceled: true, filePaths: ['/ignored'] },
  { canceled: false, filePaths: [] },
])('returns null when no folder was chosen %o', async (result) => {
  const dialogs = fakeDialogs(result)
  await expect(dialogs.pickFolder(invokeEvent('braskit://app/'))).resolves.toBeNull()
})

test('rejects every channel for an untrusted sender before doing any work', async () => {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>()
  const handle: IpcMain['handle'] = (channel, listener) => void handlers.set(channel, listener)
  const work = vi.fn(async () => null)
  registerIpc(
    { handle },
    {
      target: app,
      servers: { ensure: work as never, stopOwned: work as never },
      storage: { get: work as never, set: work as never, flush: work as never },
      pickFolder: work,
      github: {
        document: () => undefined,
        service: {
          read: work as never,
          readChecks: work as never,
          cancel: work,
          clear: work,
          detach: work,
          attach: work,
          blur: work,
        },
      },
    },
  )
  expect([...handlers.keys()].sort()).toEqual(Object.values(IPC).sort())
  for (const [channel, listener] of handlers) {
    await expect(
      async () => listener(invokeEvent('https://evil.example/'), 'key', 1),
      channel,
    ).rejects.toThrow('Untrusted sender')
  }
  expect(work).not.toHaveBeenCalled()
  for (const listener of handlers.values()) {
    await listener(invokeEvent('braskit://app/index.html'), 'key', 1)
  }
  expect(work).toHaveBeenCalledTimes(handlers.size - 4)
})

test('allows GitHub only for the exact packaged renderer document and current nonce', async () => {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>()
  const handle: IpcMain['handle'] = (channel, listener) => void handlers.set(channel, listener)
  const main = invokeEvent('braskit://app/index.html')
  const popout = invokeEvent('braskit://app/popout.html')
  const work = vi.fn(async () => null)
  const read = vi.fn(async (): Promise<GitHubReadResult> => ({ kind: 'unavailable' }))
  const readChecks = vi.fn(async (): Promise<GitHubChecksResult> => ({ kind: 'unavailable' }))
  const cancel = vi.fn()
  const clear = vi.fn()
  const original: GitHubDocument = {
    contents: main.sender,
    frame: main.senderFrame!,
    epoch: {},
    nonce: 'first-native-document',
  }
  let document: GitHubDocument | undefined = original
  registerIpc(
    { handle },
    {
      target: app,
      servers: { ensure: work as never, stopOwned: work as never },
      storage: { get: work as never, set: work as never, flush: work as never },
      pickFolder: work,
      github: {
        document: () => document,
        service: {
          read,
          readChecks,
          cancel,
          clear,
          detach: vi.fn(),
          attach: vi.fn(),
          blur: vi.fn(),
        },
      },
    },
  )
  const submit = handlers.get(IPC.githubRead)!
  const check = handlers.get(IPC.githubChecks)!
  const abort = handlers.get(IPC.githubCancel)!
  const forget = handlers.get(IPC.githubClear)!
  const request = { requestId: 'fixture', repository: 'local-fixture/sample' }
  expect(await submit(popout, original.nonce, request)).toEqual({ kind: 'unavailable' })
  expect(await submit(main, 'unrelated renderer claim', request)).toEqual({ kind: 'unavailable' })
  expect(await check(popout, original.nonce, request)).toEqual({ kind: 'unavailable' })
  expect(await check(main, 'unrelated renderer claim', request)).toEqual({ kind: 'unavailable' })
  await abort(popout, original.nonce, request.requestId)
  await forget(popout, original.nonce)
  expect(read).not.toHaveBeenCalled()
  expect(readChecks).not.toHaveBeenCalled()
  expect(cancel).not.toHaveBeenCalled()
  expect(clear).not.toHaveBeenCalled()
  await submit(main, original.nonce, request)
  await check(main, original.nonce, request)
  await abort(main, original.nonce, request.requestId)
  await forget(main, original.nonce)
  expect(read).toHaveBeenCalledExactlyOnceWith(original.epoch, request)
  expect(readChecks).toHaveBeenCalledExactlyOnceWith(original.epoch, request)
  expect(cancel).toHaveBeenCalledExactlyOnceWith(original.epoch, request.requestId)
  expect(clear).toHaveBeenCalledExactlyOnceWith(original.epoch)

  document = { ...original, epoch: {}, nonce: 'second-native-document' }
  expect(await check(main, original.nonce, request)).toEqual({ kind: 'unavailable' })
  expect(readChecks).toHaveBeenCalledTimes(1)
  expect(await submit(main, original.nonce, request)).toEqual({ kind: 'unavailable' })
  await abort(main, original.nonce, request.requestId)
  await forget(main, original.nonce)
  expect(read).toHaveBeenCalledTimes(1)
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(clear).toHaveBeenCalledTimes(1)
  await submit(main, document.nonce, request)
  await check(main, document.nonce, request)
  expect(readChecks).toHaveBeenLastCalledWith(document.epoch, request)
  expect(read).toHaveBeenLastCalledWith(document.epoch, request)
  document = undefined
  expect(await check(main, original.nonce, request)).toEqual({ kind: 'unavailable' })
  expect(readChecks).toHaveBeenCalledTimes(2)
  expect(await submit(main, original.nonce, request)).toEqual({ kind: 'unavailable' })
  expect(read).toHaveBeenCalledTimes(2)
})

test('a trusted loopback development renderer has no native GitHub capability', async () => {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>()
  const handle: IpcMain['handle'] = (channel, listener) => void handlers.set(channel, listener)
  const origin = invokeEvent(dev.url)
  const work = vi.fn(async () => null)
  const read = vi.fn(async (): Promise<GitHubReadResult> => ({ kind: 'unavailable' }))
  const readChecks = vi.fn(async (): Promise<GitHubChecksResult> => ({ kind: 'unavailable' }))
  registerIpc(
    { handle },
    {
      target: dev,
      servers: { ensure: work as never, stopOwned: work as never },
      storage: { get: work as never, set: work as never, flush: work as never },
      pickFolder: work,
      github: {
        document: () => ({
          contents: origin.sender,
          frame: origin.senderFrame!,
          epoch: {},
          nonce: 'fixture-document',
        }),
        service: {
          read,
          readChecks,
          cancel: vi.fn(),
          clear: vi.fn(),
          detach: vi.fn(),
          attach: vi.fn(),
          blur: vi.fn(),
        },
      },
    },
  )
  expect(await handlers.get(IPC.githubRead)!(origin, 'fixture-document', {})).toEqual({
    kind: 'unavailable',
  })
  expect(await handlers.get(IPC.githubChecks)!(origin, 'fixture-document', {})).toEqual({
    kind: 'unavailable',
  })
  expect(readChecks).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
})
