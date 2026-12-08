import type { Dialog, IpcMain, IpcMainInvokeEvent } from 'electron'
import { expect, test, vi } from 'vitest'
import { IPC } from '../shared/ipc-channels.ts'
import { createFolderPicker, isTrustedSender, registerIpc } from './ipc.ts'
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
  expect(work).toHaveBeenCalledTimes(handlers.size)
})
