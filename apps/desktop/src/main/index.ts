import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { APP_ORIGIN } from '@braskit/contracts'
import { detectLanguage, resources } from '@braskit/i18n'
import { resolveHome } from '@braskit/server/home'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  MessageChannelMain,
  net,
  protocol,
  screen,
  session,
} from 'electron'
import iconIco from '../../resources/icon.ico?asset'
import iconPng from '../../resources/icon.png?asset'
import { handleAppProtocol, registerAppScheme } from './app-protocol.ts'
import { createFileStorage, type FileStorage } from './client-storage.ts'
import { windowIcon } from './icon.ts'
import { GITHUB_DOCUMENT, GITHUB_PACKAGED_ARG } from '../shared/ipc-channels.ts'
import { prepareLinuxTerminalPilot } from '../terminal/linux-terminal-pilot.ts'
import { prepareLinuxTerminalResources } from '../terminal/linux-terminal-resources.ts'
import type { WorkbenchSender } from '../terminal/terminal-ownership.ts'
import { registerTerminalRequest } from '../terminal/terminal-electron.ts'
import { authorizedTerminalDocument } from '../terminal/terminal-document.ts'
import {
  terminalDocumentChannel,
  terminalPackagedArg,
  terminalScheme,
} from '../terminal/terminal-wire.ts'
import { createFolderPicker, registerIpc, type GitHubDocument } from './ipc.ts'
import { buildMenuTemplate } from './menu.ts'
import { packagedLayout, packagedServerEnv } from './packaged.ts'
import { popoutWindowOptions } from './popout.ts'
import { createPublicGitHub } from './public-github.ts'
import {
  createProbe,
  createServerManager,
  holdQuit,
  readServerInfo,
  type ServerManager,
} from './server-discovery.ts'
import { ServerStartError, startServerProcess, type ServerProcess } from './server-process.ts'
import {
  attachPermissionHandlers,
  hardenWebContents,
  isPopoutUrl,
  redactToken,
  rendererUrl,
  resolveWebTarget,
  SECURE_WEB_PREFERENCES,
  serverArgs,
  type WebTarget,
} from './window.ts'

const LOAD_RETRY_MS = 500
const LOAD_TIMEOUT_MS = 30_000
// A sandboxed preload script has to be a single CommonJS file.
const PRELOAD_PATH = fileURLToPath(new URL('../preload/index.cjs', import.meta.url))
// electron-vite rewrites each ?asset import to a path from out/main to apps/desktop/resources,
// which development and a build share. A packaged app has to ship that folder.
const WINDOW_ICON = windowIcon(process.platform, { ico: iconIco, png: iconPng })

const publicGitHub = createPublicGitHub((url, options) => fetch(url, options))

let mainWindow: BrowserWindow | undefined
let githubDocument: GitHubDocument | undefined
let terminalDocument: (Omit<WorkbenchSender, 'focused'> & { nonce: string }) | undefined
const terminalWatchers = new Set<() => void>()
const terminalFiles = prepareLinuxTerminalResources(app.isPackaged, process.resourcesPath)
let terminalPilot: ReturnType<typeof prepareLinuxTerminalPilot> | undefined
function clearTerminalDocument() {
  terminalDocument = undefined
  for (const listener of terminalWatchers) listener()
}
function currentTerminalWorkbench(): (WorkbenchSender & { nonce: string }) | undefined {
  const owner = mainWindow
  const document = terminalDocument
  if (
    !owner ||
    !document ||
    owner.isDestroyed() ||
    owner.webContents !== document.contents ||
    owner.webContents.mainFrame !== document.frame ||
    owner.webContents.getURL() !== document.url
  )
    return undefined
  return { ...document, focused: owner.isFocused() }
}
let services: { servers: ServerManager; storage: FileStorage } | undefined
let quitting = false

async function launchServer(args: string[], home: string): Promise<ServerProcess> {
  if (app.isPackaged) {
    const { nodePath, entry } = packagedLayout(process.resourcesPath, process.platform)
    return startServerProcess({
      nodePath,
      entry,
      ...(terminalFiles && { desktopProjectControl: true }),
      args,
      home,
      cwd: dirname(nodePath),
      env: packagedServerEnv(process.env),
    })
  }
  return startServerProcess({
    nodePath: process.env.BRASKIT_NODE || 'node',
    entry: fileURLToPath(import.meta.resolve('@braskit/server/main')),
    args,
  })
}

function webDistDir(): string {
  if (app.isPackaged) return packagedLayout(process.resourcesPath).web
  const manifest = fileURLToPath(import.meta.resolve('@braskit/web/package.json'))
  return join(dirname(manifest), 'dist')
}

async function loadRenderer(window: BrowserWindow, url: string, retryMs: number): Promise<void> {
  const deadline = Date.now() + retryMs
  while (!window.isDestroyed()) {
    try {
      await window.loadURL(url)
      return
    } catch (error) {
      if (window.isDestroyed()) return
      if (Date.now() >= deadline) throw error
      await delay(LOAD_RETRY_MS)
    }
  }
}

async function openMainWindow(target: WebTarget): Promise<void> {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    icon: WINDOW_ICON,
    // The development menu stays out of sight until Alt is pressed.
    autoHideMenuBar: true,
    webPreferences: {
      ...SECURE_WEB_PREFERENCES,
      preload: PRELOAD_PATH,
      ...(app.isPackaged && {
        additionalArguments: [
          GITHUB_PACKAGED_ARG,
          ...(terminalPilot?.intent ? [terminalPackagedArg] : []),
        ],
      }),
    },
  })
  mainWindow = window
  const contents = window.webContents
  const revokePublicReads = () => {
    publicGitHub.detach(contents)
    if (githubDocument?.contents === contents) githubDocument = undefined
  }
  contents.on('did-start-navigation', revokePublicReads)
  contents.on('did-start-navigation', clearTerminalDocument)
  contents.on('will-navigate', clearTerminalDocument)
  contents.on('did-navigate-in-page', clearTerminalDocument)
  contents.on('render-process-gone', clearTerminalDocument)
  contents.once('destroyed', clearTerminalDocument)
  contents.on('render-process-gone', revokePublicReads)
  contents.once('destroyed', revokePublicReads)
  window.on('blur', () => publicGitHub.blur(contents))
  contents.on('did-finish-load', () => {
    if (
      !app.isPackaged ||
      target.kind !== 'app' ||
      mainWindow !== window ||
      contents.getURL() !== APP_ORIGIN + '/index.html'
    )
      return
    if (terminalPilot?.intent) {
      const frame = contents.mainFrame
      terminalDocument = {
        contents,
        frame,
        mainFrame: frame,
        documentEpoch: {},
        url: APP_ORIGIN + '/index.html',
        nonce: randomUUID(),
      }
      frame.send(terminalDocumentChannel, terminalDocument.nonce)
    }
    const nonce = randomUUID()
    const epoch = {}
    const focused = () => mainWindow === window && !window.isDestroyed() && window.isFocused()
    publicGitHub.attach(contents, epoch, {
      focused,
      async confirm(repository, language, signal) {
        if (signal.aborted || !focused()) return false
        const copy = resources[language].translation.panel.github.consent
        const result = await dialog.showMessageBox(window, {
          type: 'question',
          title: 'GitHub',
          message: copy.title,
          detail: repository + '\n\n' + copy.detail,
          buttons: [copy.allow, copy.cancel],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
          signal,
        })
        return result.response === 0
      },
    })
    githubDocument = { contents, frame: contents.mainFrame, nonce, epoch }
    contents.send(GITHUB_DOCUMENT, nonce)
  })
  window.once('ready-to-show', () => window.show())
  window.on('closed', () => {
    clearTerminalDocument()
    mainWindow = undefined
  })
  // Replaces the deny-all handler that every web contents starts with.
  window.webContents.setWindowOpenHandler(({ url, features }) =>
    isPopoutUrl(target, url)
      ? {
          action: 'allow',
          overrideBrowserWindowOptions: popoutWindowOptions(window, features, screen, WINDOW_ICON),
        }
      : { action: 'deny' },
  )
  // In development the web dev server may still be starting.
  const retryMs = target.kind === 'url' ? LOAD_TIMEOUT_MS : 0
  await loadRenderer(window, rendererUrl(target), retryMs)
}

function describeError(error: unknown): string {
  if (error instanceof ServerStartError && error.stderrTail) {
    return `${error.message}\n\n${error.stderrTail}`
  }
  return error instanceof Error ? error.message : String(error)
}

function quitWithError(title: string, error: unknown): void {
  if (quitting) return
  dialog.showErrorBox(title, redactToken(describeError(error)))
  app.quit()
}

async function start(): Promise<void> {
  await app.whenReady()
  if (quitting) return
  const distDir = webDistDir()
  handleAppProtocol({ protocol, net }, distDir)
  const target = resolveWebTarget(app.isPackaged ? {} : process.env, distDir)
  const menu = buildMenuTemplate(process.platform, { dev: !app.isPackaged })
  Menu.setApplicationMenu(menu && Menu.buildFromTemplate(menu))
  app.on('web-contents-created', (_event, contents) => hardenWebContents(contents, target))
  attachPermissionHandlers(session.defaultSession, target, (line) =>
    process.stderr.write(`${line}\n`),
  )
  const home = resolveHome({ env: process.env, cwd: process.cwd(), homedir: homedir() })
  const servers = createServerManager({
    home,
    spawn: () => launchServer(serverArgs(target), home),
    probe: createProbe(app.getVersion()),
    // A packaged app always owns its bundled server, never a source/dev process.
    readInfo: app.isPackaged ? async () => null : readServerInfo,
  })
  const storage = createFileStorage(join(app.getPath('userData'), 'client-state'))
  services = { servers, storage }
  const pickFolder = createFolderPicker({ BrowserWindow, dialog })
  registerIpc(ipcMain, {
    target,
    servers,
    storage,
    pickFolder,
    github: { document: () => githubDocument, service: publicGitHub },
  })
  // Started before the window: a server that cannot start is reported in a native dialog
  // instead of leaving the interface to retry forever.
  try {
    await servers.ensure()
  } catch (error) {
    quitWithError('Braskit server failed to start', error)
    return
  }
  if (quitting) return
  if (terminalFiles && target.kind === 'app') {
    try {
      const language = detectLanguage(app.getPreferredSystemLanguages())
      terminalPilot = prepareLinuxTerminalPilot({
        files: terminalFiles,
        language,
        Window: BrowserWindow,
        MessageChannel: MessageChannelMain,
        dialog,
        partition: session.fromPartition('braskit-terminal-isolated-v1', { cache: false }),
        trustedWorkbenchUrl: rendererUrl(target),
        currentWorkbench: currentTerminalWorkbench,
        watchWorkbench(listener) {
          terminalWatchers.add(listener)
          return () => {
            terminalWatchers.delete(listener)
          }
        },
        projects: () => servers.ownedDesktopProjects?.(),
        reportUncertainCleanup(pilotLanguage) {
          const copy = resources[pilotLanguage].translation.shell.terminalWindow
          dialog.showErrorBox(copy.title, copy.uncertain)
        },
        nativeOwner: (owner) =>
          mainWindow?.webContents === owner.contents ? mainWindow : undefined,
      })
      registerTerminalRequest(
        ipcMain,
        (event, nonce) =>
          authorizedTerminalDocument(
            currentTerminalWorkbench(),
            event.sender,
            event.senderFrame,
            nonce,
          ),
        terminalPilot.intent,
      )
    } catch {
      terminalPilot = undefined
    }
  }
  try {
    await openMainWindow(target)
  } catch (error) {
    quitWithError('Braskit failed to load the interface', error)
  }
}

// A separate profile, for tests and development. It also gets its own single-instance lock,
// so it has to be in place before that lock is requested.
const userDataDir = process.env.BRASKIT_USER_DATA_DIR
if (userDataDir) {
  const dir = resolve(userDataDir)
  // setPath throws for a directory that does not exist.
  mkdirSync(dir, { recursive: true })
  app.setPath('userData', dir)
  // Without this, Chromium would keep its caches in the default profile.
  app.setPath('sessionData', dir)
}

// Electron accepts scheme privileges only before it is ready.
registerAppScheme(protocol, terminalFiles ? terminalScheme : undefined)

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore()
    mainWindow?.focus()
  })
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', () => {
    quitting = true
    clearTerminalDocument()
  })
  // The client state goes to disk and the server started by this app exits before it does.
  holdQuit(app, () => {
    if (!services) return undefined
    const { servers, storage } = services
    // The server is stopped even if the last writes failed.
    return (terminalPilot?.shutdown() ?? Promise.resolve())
      .finally(() => storage.flush())
      .finally(() => servers.stopOwned())
  })
  // Not awaited: Electron emits "ready" only after this module has finished loading.
  void start()
} else {
  app.quit()
}
