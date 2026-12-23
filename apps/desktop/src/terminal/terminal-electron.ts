import type {
  BrowserWindow,
  Dialog,
  IpcMain,
  IpcMainInvokeEvent,
  MessageChannelMain,
  Session,
} from 'electron'
import { resources, type Language } from '@braskit/i18n'
import { SECURE_WEB_PREFERENCES } from '../main/window.ts'
import {
  terminalOrigin,
  terminalPage,
  terminalPortChannel,
  terminalRequestChannel,
  terminalScheme,
} from './terminal-wire.ts'
import type { Binding, WorkbenchSender } from './terminal-ownership.ts'
import { displayNativeFolder, type NativeTerminalIntent } from './native-terminal-intent.ts'

const allowed = new Map([
  [terminalPage, 'text/html; charset=utf-8'],
  [terminalOrigin + '/terminal.js', 'text/javascript; charset=utf-8'],
  [terminalOrigin + '/terminal.css', 'text/css; charset=utf-8'],
])
const csp = [
  "default-src 'none'",
  "script-src 'self'",
  "script-src-attr 'none'",
  "style-src 'self'",
  // xterm 6 emits its grid and theme rules into elements. This exception is restricted
  // to this network-denied document, not inline attrs, scripts, the Workbench or clips.
  "style-src-elem 'self' 'unsafe-inline'",
  "style-src-attr 'none'",
  "img-src 'none'",
  "font-src 'none'",
  "media-src 'none'",
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "worker-src 'none'",
].join('; ')

// Call on a separate, explicitly non-persistent partition, never on defaultSession.
export function lockTerminalSession(scope: Session, assets: ReadonlyMap<string, Uint8Array>): void {
  scope.setPermissionRequestHandler((_contents, _permission, answer) => answer(false))
  scope.setPermissionCheckHandler(() => false)
  scope.on('will-download', (event) => event.preventDefault())
  scope.webRequest.onBeforeRequest((request, answer) =>
    answer({ cancel: !allowed.has(request.url) }),
  )
  scope.protocol.handle(terminalScheme, (request) => {
    const type = allowed.get(request.url)
    const bytes = assets.get(request.url)
    if (request.method !== 'GET' || !type || !bytes) return new Response(null, { status: 404 })
    return new Response(new Uint8Array(bytes), {
      headers: {
        'Content-Type': type,
        'Content-Security-Policy': csp,
        'X-Content-Type-Options': 'nosniff',
      },
    })
  })
}

export function terminalProjectDisplayName(configuredName: string): string | undefined {
  // Neither an accidental path-shaped project name nor bidi controls should enter
  // OS window metadata or the terminal renderer. The native modal owns the exact path.
  const clean = configuredName.trim()
  if (!clean || /[/\\]/.test(clean)) return undefined
  const characters = Array.from(clean)
  const bounded = characters.slice(0, 80).join('')
  return displayNativeFolder(bounded) + (characters.length > 80 ? '...' : '')
}

export async function openTerminalSurface(options: {
  Window: typeof BrowserWindow
  partition: Session
  preload: string
  projectRevision: object
  configuredProjectName: string
  language: Language
  signal: AbortSignal
  invalidated(): void
}) {
  const copy = resources[options.language].translation.shell.terminalWindow
  const project = terminalProjectDisplayName(options.configuredProjectName) ?? copy.selectedProject
  const w = new options.Window({
    width: 900,
    height: 520,
    show: false,
    title: copy.title,
    webPreferences: {
      ...SECURE_WEB_PREFERENCES,
      preload: options.preload,
      session: options.partition,
      devTools: false,
      webviewTag: false,
      navigateOnDragDrop: false,
    },
  })
  const documentEpoch = {}
  const onInvalidated = new Set([options.invalidated])
  let lost = false
  let loaded = false
  let startSeen = false
  let sent = false
  let cleanupFailed = false
  function invalidate() {
    if (lost) return
    lost = true
    for (const f of onInvalidated) {
      try {
        f()
      } catch {
        cleanupFailed = true
      }
    }
    onInvalidated.clear()
  }
  function prevent(event: { preventDefault(): void }) {
    try {
      event.preventDefault()
    } catch {
      cleanupFailed = true
    } finally {
      invalidate()
    }
  }
  function destroy() {
    invalidate()
    let closed = false
    try {
      closed = w.isDestroyed()
    } catch {
      cleanupFailed = true
    }
    if (!closed) {
      try {
        w.destroy()
      } catch {
        cleanupFailed = true
      }
    }
    if (cleanupFailed) throw new TerminalSurfaceSetupError(true)
  }

  // From the instant construction succeeds, any failed listener, load, or document
  // observation retires this exact owned window under the same error contract.
  try {
    const contents = w.webContents
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', prevent)
    contents.on('will-frame-navigate', prevent)
    contents.on('will-redirect', prevent)
    contents.on('will-attach-webview', prevent)
    contents.on('did-start-navigation', () => {
      if (loaded || startSeen) invalidate()
      startSeen = true
    })
    contents.on('render-process-gone', invalidate)
    contents.once('destroyed', invalidate)
    w.once('closed', invalidate)
    w.on('page-title-updated', (event) => event.preventDefault())
    const deadline = AbortSignal.any([options.signal, AbortSignal.timeout(8_000)])
    const abortLoad = () => {
      try {
        destroy()
      } catch {
        cleanupFailed = true
      }
    }
    try {
      if (deadline.aborted) throw new Error('Terminal surface cancelled')
      deadline.addEventListener('abort', abortLoad, { once: true })
      await rejectOnAbort(w.loadURL(terminalPage), deadline)
      loaded = true
    } finally {
      deadline.removeEventListener('abort', abortLoad)
    }

    const frame = contents.mainFrame
    function observe(): Binding | undefined {
      if (
        lost ||
        !loaded ||
        w.isDestroyed() ||
        contents.isDestroyed() ||
        contents.mainFrame !== frame ||
        frame.url !== terminalPage ||
        contents.session !== options.partition
      ) {
        return undefined
      }
      return {
        contents,
        frame,
        mainFrame: contents.mainFrame,
        documentEpoch,
        projectRevision: options.projectRevision,
        canonicalUrl: frame.url,
      }
    }
    if (!observe()) throw new Error('Terminal surface unavailable')
    return {
      observe,
      onInvalidated(f: () => void) {
        if (lost) f()
        else onInvalidated.add(f)
      },
      destroy,
      show() {
        if (observe()) w.show()
      },
      takePort(Channel: typeof MessageChannelMain, generation: number) {
        if (!observe() || sent) throw new Error('Terminal surface unavailable')
        sent = true
        const { port1, port2 } = new Channel()
        try {
          // webContents.postMessage targets only the main frame we just revalidated.
          contents.postMessage(
            terminalPortChannel,
            { generation, language: options.language, project },
            [port2],
          )
          return port1
        } catch {
          let failed = false
          for (const port of [port1, port2]) {
            try {
              port.close()
            } catch {
              failed = true
            }
          }
          throw new TerminalSurfaceSetupError(failed)
        }
      },
    }
  } catch {
    try {
      destroy()
    } catch {
      cleanupFailed = true
    }
    throw new TerminalSurfaceSetupError(cleanupFailed)
  }
}

export class TerminalSurfaceSetupError extends Error {
  readonly cleanupFailed: boolean

  constructor(cleanupFailed: boolean) {
    super('Terminal surface unavailable')
    this.cleanupFailed = cleanupFailed
  }
}

// Cancellation settles the caller even if an OS API leaves a stale promise outstanding.
// The caller must still prevent any replacement native dialog until the old native promise settles.
export function rejectOnAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const rejectAbort = () => reject(new Error('Terminal action cancelled'))
    void work.then(
      (value) => {
        signal.removeEventListener('abort', rejectAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', rejectAbort)
        reject(error)
      },
    )
    if (signal.aborted) rejectAbort()
    else signal.addEventListener('abort', rejectAbort, { once: true })
  })
}

export function pickTerminalFolder(
  dialog: Pick<Dialog, 'showOpenDialog'>,
  owner: BrowserWindow,
  language: Language,
) {
  return dialog
    .showOpenDialog(owner, {
      title: resources[language].translation.shell.terminalWindow.pick,
      properties: ['openDirectory', 'dontAddToRecent'],
    })
    .then((selection) =>
      selection.canceled || selection.filePaths.length !== 1 ? undefined : selection.filePaths[0],
    )
}

export function confirmTerminal(
  dialog: Pick<Dialog, 'showMessageBox'>,
  owner: BrowserWindow,
  canonicalRoot: string,
  language: Language,
  signal: AbortSignal,
): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false)
  const copy = resources[language].translation.shell.terminalWindow
  return dialog
    .showMessageBox(owner, {
      type: 'warning',
      buttons: [copy.cancel, copy.open],
      defaultId: 0,
      cancelId: 0,
      title: copy.title,
      message: copy.confirm,
      detail: displayNativeFolder(canonicalRoot) + '\n\n' + copy.risk + '\n\n' + copy.selected,
      noLink: true,
      signal,
    })
    .then((answer) => !signal.aborted && answer.response === 1)
}

// Register only when verified runtime and project resolver are installed. No default bootstrap.
export function registerTerminalRequest(
  ipc: Pick<IpcMain, 'handle' | 'removeHandler'>,
  observe: (event: IpcMainInvokeEvent, nonce: unknown) => WorkbenchSender | undefined,
  intent: NativeTerminalIntent | undefined,
): (() => void) | undefined {
  if (!intent) return undefined
  ipc.handle(terminalRequestChannel, async (event, ...payload: unknown[]) => {
    const [nonce, language] = payload
    if (payload.length !== 2 || (language !== 'en' && language !== 'ru')) return 'unavailable'
    try {
      const sender = observe(event, nonce)
      return sender?.focused ? await intent.request(sender, language) : 'unavailable'
    } catch {
      return 'unavailable'
    }
  })
  return () => ipc.removeHandler(terminalRequestChannel)
}
