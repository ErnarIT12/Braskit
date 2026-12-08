import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, dialog } from 'electron'
import { ServerStartError, startServerProcess, type ServerProcess } from './server-process.ts'
import {
  isAllowedNavigation,
  rendererLocation,
  resolveWebTarget,
  SECURE_WEB_PREFERENCES,
} from './window.ts'

const LOAD_RETRY_MS = 500
const LOAD_TIMEOUT_MS = 30_000

let mainWindow: BrowserWindow | undefined
let server: Promise<ServerProcess> | undefined
let stoppingServer = false
let serverStopped = false
let quitting = false

async function launchServer(): Promise<ServerProcess> {
  return startServerProcess({
    nodePath: process.env.BRASKIT_NODE || 'node',
    entry: fileURLToPath(import.meta.resolve('@braskit/server/main')),
  })
}

function webDistIndex(): string {
  const manifest = fileURLToPath(import.meta.resolve('@braskit/web/package.json'))
  return join(dirname(manifest), 'dist', 'index.html')
}

async function loadRenderer(
  window: BrowserWindow,
  location: ReturnType<typeof rendererLocation>,
): Promise<void> {
  // A URL means development, where the web dev server may still be starting.
  const deadline = Date.now() + ('url' in location ? LOAD_TIMEOUT_MS : 0)
  while (!window.isDestroyed()) {
    try {
      if ('url' in location) await window.loadURL(location.url)
      else await window.loadFile(location.file, { query: location.query })
      return
    } catch (error) {
      if (window.isDestroyed()) return
      if (Date.now() >= deadline) throw error
      await delay(LOAD_RETRY_MS)
    }
  }
}

async function openMainWindow(serverWsUrl: string): Promise<void> {
  const target = resolveWebTarget(process.env, webDistIndex())
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    webPreferences: { ...SECURE_WEB_PREFERENCES },
  })
  mainWindow = window
  window.once('ready-to-show', () => window.show())
  window.on('closed', () => {
    mainWindow = undefined
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => {
    if (!isAllowedNavigation(target, event.url)) event.preventDefault()
  })
  await loadRenderer(window, rendererLocation(target, serverWsUrl))
}

function describeError(error: unknown): string {
  if (error instanceof ServerStartError && error.stderrTail) {
    return `${error.message}\n\n${error.stderrTail}`
  }
  return error instanceof Error ? error.message : String(error)
}

function quitWithError(title: string, error: unknown): void {
  if (quitting) return
  dialog.showErrorBox(title, describeError(error))
  app.quit()
}

async function start(): Promise<void> {
  await app.whenReady()
  if (quitting) return
  server = launchServer()
  let serverWsUrl: string
  try {
    serverWsUrl = (await server).ready.wsUrl
  } catch (error) {
    quitWithError('Braskit server failed to start', error)
    return
  }
  if (quitting) return
  try {
    await openMainWindow(serverWsUrl)
  } catch (error) {
    quitWithError('Braskit failed to load the interface', error)
  }
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore()
    mainWindow?.focus()
  })
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', () => {
    quitting = true
  })
  // Electron does not wait for promises, so quitting is held until the server has exited.
  app.on('will-quit', (event) => {
    if (!server || serverStopped) return
    event.preventDefault()
    if (stoppingServer) return
    stoppingServer = true
    void server
      .then((running) => running.stop())
      .catch(() => {}) // A server that never started has nothing to stop.
      .finally(() => {
        serverStopped = true
        app.quit()
      })
  })
  // Not awaited: Electron emits "ready" only after this module has finished loading.
  void start()
} else {
  app.quit()
}
