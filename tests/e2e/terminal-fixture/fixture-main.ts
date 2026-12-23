// QA-only entry: install this file under tests/e2e/terminal-fixture, never in the
// normal app build. This fixture has no renderer URL, chosen executable or command option.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  MessageChannelMain,
  protocol,
  session,
  type IpcMainInvokeEvent,
  type MessageBoxOptions,
  type OpenDialogOptions,
} from 'electron'
import { SECURE_WEB_PREFERENCES } from '../../../apps/desktop/src/main/window.ts'
import { registerAppScheme } from '../../../apps/desktop/src/main/app-protocol.ts'
import { authorizedTerminalDocument } from '../../../apps/desktop/src/terminal/terminal-document.ts'
import { registerTerminalRequest } from '../../../apps/desktop/src/terminal/terminal-electron.ts'
import { prepareLinuxTerminalResources } from '../../../apps/desktop/src/terminal/linux-terminal-resources.ts'
import { prepareLinuxTerminalPilot } from '../../../apps/desktop/src/terminal/linux-terminal-pilot.ts'
import type { WorkbenchSender } from '../../../apps/desktop/src/terminal/terminal-ownership.ts'
import {
  terminalDocumentChannel,
  terminalOrigin,
  terminalPackagedArg,
  terminalScheme,
  terminalPage,
} from '../../../apps/desktop/src/terminal/terminal-wire.ts'

const install = '/opt/braskit-terminal-fixture'
const root = join(install, 'resources')
const workbench = 'braskit://app/index.html'
if (
  !app.isPackaged ||
  app.getName() !== 'Braskit Terminal Fixture' ||
  process.platform !== 'linux' ||
  process.arch !== 'x64' ||
  !process.getuid?.() ||
  realpathSync(process.resourcesPath) !== root ||
  process.argv.includes('--no-sandbox') ||
  prepareLinuxTerminalResources(true, root) !== undefined
) {
  throw new Error('Refusing to run outside the audited QA fixture with production gate closed')
}

app.enableSandbox()
registerAppScheme(protocol, terminalScheme)

const profile = mkdtempSync(join(realpathSync(tmpdir()), 'braskit-terminal-fixture-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
const directory = mkdtempSync(join(realpathSync(tmpdir()), 'braskit-fixture-project-'))
const language = 'en'
const quarantine = process.argv.includes('--braskit-terminal-fixture-quarantine')
let window: BrowserWindow | undefined
let document: (WorkbenchSender & { nonce: string }) | undefined
const watchers = new Set<() => void>()
const observed = {
  picks: 0,
  modals: 0,
  modalReturns: 0,
  abortedModals: 0,
  uncertain: 0,
  terminalCreates: 0,
  closed: 0,
  released: 0,
}
let retained: { nonce: string; language: unknown } | undefined
type Handler = Parameters<Parameters<typeof registerTerminalRequest>[0]['handle']>[1]
let terminalHandler: Handler | undefined
const counts = () => ({ ...observed })
function revoke() {
  document = undefined
  for (const listener of watchers) listener()
}
function current() {
  if (
    !window ||
    window.isDestroyed() ||
    !document ||
    window.webContents !== document.contents ||
    window.webContents.mainFrame !== document.frame ||
    window.webContents.getURL() !== workbench
  )
    return undefined
  return { ...document, focused: window.isFocused() }
}

// Assert the actual constructor arguments for each fixture window, including those
// supplied by the production terminal surface. These are requests, not kernel proof.
class CheckedFixtureWindow extends BrowserWindow {
  constructor(options: ConstructorParameters<typeof BrowserWindow>[0]) {
    const prefs = options?.webPreferences
    if (prefs?.sandbox !== true || prefs.contextIsolation !== true)
      throw new Error('Fixture window requires sandbox and context isolation')
    super(options)
  }
}

class FixtureTerminalWindow extends CheckedFixtureWindow {
  constructor(options: ConstructorParameters<typeof BrowserWindow>[0]) {
    super(options)
    observed.terminalCreates++
    this.once('closed', () => {
      observed.closed++
    })
    if (quarantine) {
      this.webContents.setWindowOpenHandler = () => {
        throw new Error('QA simulated listener setup fault')
      }
      const destroy = this.destroy.bind(this)
      this.destroy = () => {
        destroy() // The test never intentionally strands a real Chromium window.
        throw new Error('QA simulated uncertain result after destruction')
      }
    }
  }
}

const contentsOnly = new Map<string, [string, string]>([
  [
    workbench,
    [
      'text/html',
      '<!doctype html><html><title>Braskit QA fixture</title>' +
        '<button id="open">Local Terminal</button><output id="status"></output>' +
        '<script src="/fixture.js"></script></html>',
    ],
  ],
  [
    'braskit://app/fixture.js',
    [
      'text/javascript',
      "document.querySelector('#open').addEventListener('click', async () => {" +
        "document.querySelector('#status').textContent = await window.braskit.terminal.request('en');" +
        '});',
    ],
  ],
])

void app.whenReady().then(async () => {
  protocol.handle('braskit', (request) => {
    const item = contentsOnly.get(request.url)
    if (request.method !== 'GET' || !item) return new Response(null, { status: 404 })
    return new Response(item[1], {
      headers: {
        'Content-Type': item[0],
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; frame-ancestors 'none'",
      },
    })
  })
  const assets = new Map([
    [terminalPage, readFileSync(join(root, 'terminal/index.html'))],
    [terminalOrigin + '/terminal.js', readFileSync(join(root, 'terminal/terminal.js'))],
    [terminalOrigin + '/terminal.css', readFileSync(join(root, 'terminal/terminal.css'))],
  ])
  const isolated = session.fromPartition('braskit-ci-terminal-only', { cache: false })
  const pilot = prepareLinuxTerminalPilot({
    files: {
      node: join(root, 'runtime/node'),
      supervisor: join(root, 'terminal/braskit-pty-fixture'),
      worker: join(root, 'terminal/terminal-worker.mjs'),
      preload: join(root, 'terminal/terminal-preload.cjs'),
      assets,
    },
    Window: FixtureTerminalWindow,
    MessageChannel: MessageChannelMain,
    partition: isolated,
    dialog: {
      showOpenDialog: (owner: BrowserWindow, options: OpenDialogOptions) => {
        observed.picks++
        return dialog.showOpenDialog(owner, options)
      },
      showMessageBox: (owner: BrowserWindow, options: MessageBoxOptions) => {
        observed.modals++
        return dialog.showMessageBox(owner, options).then((result) => {
          observed.modalReturns++
          if (options.signal?.aborted) observed.abortedModals++
          return result
        })
      },
    } as unknown as typeof dialog,
    currentWorkbench: current,
    watchWorkbench(listener) {
      watchers.add(listener)
      return () => {
        watchers.delete(listener)
      }
    },
    nativeOwner: (sender) => (window?.webContents === sender.contents ? window : undefined),
    language,
    trustedWorkbenchUrl: workbench,
    reportUncertainCleanup() {
      observed.uncertain++
    },
    projects: () => ({
      ready: () => true,
      close() {},
      async acquireNativeFolder(path) {
        if (path !== directory) return undefined
        let valid = true
        return {
          project: { id: 'qa-fixture', name: 'QA reporter project', canonicalRoot: directory },
          revision: {},
          valid: () => valid,
          release() {
            if (valid) observed.released++
            valid = false
          },
        }
      },
    }),
  })
  registerTerminalRequest(
    {
      handle(channel, handler) {
        terminalHandler = handler
        ipcMain.handle(channel, (event, nonce: unknown, preference: unknown) => {
          if (typeof nonce === 'string') retained = { nonce, language: preference }
          return handler(event, nonce, preference)
        })
      },
      removeHandler(channel) {
        ipcMain.removeHandler(channel)
      },
    },
    (event, nonce) => authorizedTerminalDocument(current(), event.sender, event.senderFrame, nonce),
    pilot.intent,
  )
  const main = new CheckedFixtureWindow({
    show: true,
    webPreferences: {
      ...SECURE_WEB_PREFERENCES,
      preload: join(root, 'app/out/preload/index.cjs'),
      additionalArguments: [terminalPackagedArg],
      devTools: false,
    },
  })
  window = main
  main.webContents.on('did-start-navigation', revoke)
  main.webContents.on('did-navigate-in-page', revoke)
  main.webContents.on('render-process-gone', revoke)
  main.webContents.once('destroyed', revoke)
  main.webContents.on('did-finish-load', () => {
    if (main.webContents.getURL() !== workbench) return
    const frame = main.webContents.mainFrame
    document = {
      contents: main.webContents,
      frame,
      mainFrame: frame,
      documentEpoch: {},
      url: workbench,
      nonce: randomUUID(),
      focused: main.isFocused(),
    }
    frame.send(terminalDocumentChannel, document.nonce)
  })
  let stopping = false
  app.on('before-quit', (event) => {
    revoke()
    if (stopping) return
    stopping = true
    event.preventDefault()
    void pilot.shutdown().finally(() => app.quit())
  })
  app.on('will-quit', () => {
    for (const path of [profile, directory]) rmSync(path, { recursive: true, force: true })
  })

  // Main process automation only. Nothing is exposed to either renderer/preload.
  Object.assign(globalThis, {
    braskitCiFixture: {
      directory,
      counts,
      async retryStaleDocument() {
        if (!retained || !document || !terminalHandler || !main.isFocused())
          return 'fixture-not-ready'
        return terminalHandler(
          {
            sender: main.webContents,
            senderFrame: main.webContents.mainFrame,
          } as IpcMainInvokeEvent,
          retained.nonce,
          retained.language,
        )
      },
    },
  })
  await main.loadURL(workbench)
})
