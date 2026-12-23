import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  realpathSync,
  statfsSync,
} from 'node:fs'
import { dirname, isAbsolute } from 'node:path'
import { Duplex, Readable, Writable } from 'node:stream'
import type { OwnedDesktopProjects } from '@braskit/server/desktop-project-control'
import type { Language } from '@braskit/i18n'
import type { BrowserWindow, Dialog, MessageChannelMain, Session } from 'electron'
import { createNativeTerminalIntent, type TerminalIntentLease } from './native-terminal-intent.ts'
import {
  confirmTerminal,
  lockTerminalSession,
  openTerminalSurface,
  pickTerminalFolder,
  rejectOnAbort,
  TerminalSurfaceSetupError,
} from './terminal-electron.ts'
import { bindTerminalRelay, TerminalRelaySetupError } from './terminal-relay.ts'
import type { WorkbenchSender } from './terminal-ownership.ts'

// Returned only after an installed package's exact runtime and display assets have been verified.
export type VerifiedLinuxTerminalFiles = Readonly<{
  node: string
  supervisor: string
  worker: string
  preload: string
  assets: ReadonlyMap<string, Uint8Array>
}>

type Pin = TerminalIntentLease['pin'] & Readonly<{ fd: number; device: string; inode: string }>
const localFsTypes = new Set([0xef53n, 0x58465342n, 0x9123683en, 0x01021994n, 0x794c7630n])

function pinFolder(root: string, invalidate: () => void): Pin | undefined {
  let fd: number | undefined
  try {
    if (
      !isAbsolute(root) ||
      realpathSync(root) !== root ||
      !localFsTypes.has(statfsSync(root, { bigint: true }).type)
    )
      return undefined
    fd = openSync(
      root,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    const opened = fd
    const initial = fstatSync(opened, { bigint: true })
    if (!initial.isDirectory() || !initial.ino) {
      closeSync(opened)
      return undefined
    }
    let retired = false
    function valid(): boolean {
      if (retired) return false
      try {
        const current = lstatSync(root, { bigint: true })
        return (
          current.isDirectory() &&
          current.dev === initial.dev &&
          current.ino === initial.ino &&
          realpathSync(root) === root
        )
      } catch {
        return false
      }
    }
    if (!valid()) {
      closeSync(opened)
      return undefined
    }
    const watch = setInterval(() => {
      if (!valid()) invalidate()
    }, 250)
    return {
      fd: opened,
      canonicalRoot: root,
      device: initial.dev.toString(),
      inode: initial.ino.toString(),
      valid,
      close() {
        if (!retired) {
          retired = true
          clearInterval(watch)
          closeSync(opened)
        }
      },
    }
  } catch {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        /* No next owner can receive this descriptor. */
      }
    }
    return undefined
  }
}

function within<T>(promise: Promise<T>, milliseconds: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const deadline = setTimeout(() => resolve(fallback), milliseconds)
    void promise.then(
      (value) => {
        clearTimeout(deadline)
        resolve(value)
      },
      () => {
        clearTimeout(deadline)
        resolve(fallback)
      },
    )
  })
}

function spawnTerminal(files: VerifiedLinuxTerminalFiles, pin: Pin, generation: number) {
  if (!pin.valid()) throw new Error('Terminal project is unavailable')
  const child = spawn(
    files.node,
    [files.worker, String(generation), files.supervisor, pin.device, pin.inode],
    {
      stdio: ['pipe', 'pipe', 'ignore', pin.fd, 'pipe', 'pipe'],
      env: {},
      cwd: dirname(files.node),
    },
  )
  const input = child.stdin
  const output = child.stdout
  const extra: readonly unknown[] = child.stdio
  const statusDescriptor = extra[4]
  const lifetimeDescriptor = extra[5]
  const readyPipe = statusDescriptor instanceof Readable ? statusDescriptor : undefined
  const lifeline = lifetimeDescriptor instanceof Duplex ? lifetimeDescriptor : undefined
  let reportedExit = false
  let stopped = false
  const exit = new Promise<boolean>((resolve) => {
    child.on('error', () => resolve(false))
    child.once('close', (code) => {
      reportedExit = true
      resolve(code === 0)
    })
  })
  function stop() {
    if (stopped) return
    stopped = true
    // First close the direct native lifeline, then retire the generic worker transport.
    // No signal hits a bare PID and this call never assumes the shell is already gone.
    lifeline?.destroy()
    input?.destroy()
    output?.destroy()
    readyPipe?.destroy()
  }
  for (const pipe of [input, output, readyPipe, lifeline]) pipe?.on('error', stop)
  const announced = new Promise<boolean>((resolve) => {
    if (!readyPipe || !lifeline || !(input instanceof Writable) || !(output instanceof Readable)) {
      stop()
      resolve(false)
      return
    }
    let seen = false
    readyPipe.on('data', (data: unknown) => {
      if (stopped || seen || !(data instanceof Buffer) || data.length !== 1 || data[0] !== 0x52) {
        stop()
        resolve(false)
      } else seen = true
    })
    readyPipe.once('end', () => resolve(seen && !stopped))
    readyPipe.once('close', () => resolve(false))
    readyPipe.once('error', () => resolve(false))
    void exit.then(() => resolve(false))
  })
  return {
    input,
    output,
    stop,
    async ready() {
      return (await within(announced, 4_200, false)) && !reportedExit && !stopped
    },
    onExit(f: () => void) {
      void exit.then(f, f)
    },
    async dispose() {
      stop()
      if (!(await within(exit, 4_500, false))) throw new Error('Terminal cleanup was not confirmed')
    },
  }
}

export function prepareLinuxTerminalPilot(deps: {
  files: VerifiedLinuxTerminalFiles
  Window: typeof BrowserWindow
  dialog: Dialog
  MessageChannel: typeof MessageChannelMain
  partition: Session
  currentWorkbench(): WorkbenchSender | undefined
  watchWorkbench(listener: () => void): () => void
  nativeOwner(sender: WorkbenchSender): BrowserWindow | undefined
  projects(): OwnedDesktopProjects | undefined
  /** Internal adapter injection for installed-fixture tests, never an IPC setting. */
  startWorker?: typeof spawnTerminal
  trustedWorkbenchUrl: string
  language: Language
  reportUncertainCleanup(language: Language): void
}) {
  lockTerminalSession(deps.partition, deps.files.assets)
  let generation = 0
  let quarantined = false
  const shutdownSignal = new AbortController()
  let closing = false
  let nativeDialogPending = false
  let active: (() => Promise<void>) | undefined
  const pins = new WeakSet<Pin>()

  const intent = createNativeTerminalIntent({
    trustedWorkbenchUrl: deps.trustedWorkbenchUrl,
    currentWorkbench: deps.currentWorkbench,
    watchWorkbench: deps.watchWorkbench,
    async pickFolder(sender, signal, language = deps.language) {
      if (quarantined || closing || !deps.projects() || nativeDialogPending || signal?.aborted)
        throw new Error('Terminal project registry unavailable')
      const owner = !quarantined && !closing ? deps.nativeOwner(sender) : undefined
      if (!owner) return undefined
      const live = AbortSignal.any([
        shutdownSignal.signal,
        AbortSignal.timeout(60_000),
        ...(signal ? [signal] : []),
      ])
      nativeDialogPending = true
      try {
        const picker = pickTerminalFolder(deps.dialog, owner, language)
        void picker.then(
          () => {
            nativeDialogPending = false
          },
          () => {
            nativeDialogPending = false
          },
        )
        // Electron's directory chooser has no AbortSignal option. On stale owner or timeout,
        // its eventual answer is ignored and no other native picker can replace it mid-flight.
        return await rejectOnAbort(picker, live)
      } catch (error) {
        if (!live.aborted) nativeDialogPending = false
        throw error
      }
    },
    acquireNativeFolder(folder, revoke) {
      return deps.projects()?.acquireNativeFolder(folder, revoke) ?? Promise.resolve(undefined)
    },
    async pinNativeDirectory(root, revoke) {
      const pin = pinFolder(root, revoke)
      if (pin) pins.add(pin)
      return pin
    },
    async confirmAndOpen(sender, lease, language = deps.language) {
      const owner = deps.nativeOwner(sender)
      const pin = lease.pin as Pin
      if (
        !owner?.isFocused() ||
        !pins.has(pin) ||
        !lease.valid() ||
        closing ||
        quarantined ||
        generation === Number.MAX_SAFE_INTEGER
      )
        return { result: 'unavailable' }
      if (nativeDialogPending) return { result: 'busy' }
      const consent = AbortSignal.any([
        lease.signal,
        shutdownSignal.signal,
        AbortSignal.timeout(60_000),
      ])
      nativeDialogPending = true
      try {
        const prompt = confirmTerminal(
          deps.dialog,
          owner,
          lease.pin.canonicalRoot,
          language,
          consent,
        )
        void prompt.then(
          () => {
            nativeDialogPending = false
          },
          () => {
            nativeDialogPending = false
          },
        )
        if (!(await rejectOnAbort(prompt, consent))) return { result: 'declined' }
      } catch {
        if (!consent.aborted) nativeDialogPending = false
        return { result: 'unavailable' }
      }

      if (!lease.valid() || closing || quarantined) return { result: 'unavailable' }
      const epoch = ++generation
      let surface: Awaited<ReturnType<typeof openTerminalSurface>> | undefined
      let worker: ReturnType<typeof spawnTerminal> | undefined
      let disposeRelay: (() => void) | undefined
      let unwatch: (() => void) | undefined
      let invalidated = false
      let disposal: Promise<void> | undefined
      let startup = true
      let opened = false
      let startupDone: () => void = () => {}
      const afterStartup = new Promise<void>((resolve) => {
        startupDone = resolve
      })
      let released: () => void = () => {}
      let uncertain: (error: unknown) => void = () => {}
      const disposed = new Promise<void>((resolve, reject) => {
        released = resolve
        uncertain = reject
      })
      void disposed.catch(() => {})
      function dispose(): Promise<void> {
        invalidated = true
        if (disposal) return disposal
        disposal = Promise.resolve().then(async () => {
          // Cancel the direct native lifeline immediately; no resource adapter may skip this.
          try {
            worker?.stop()
          } catch {
            quarantined = true
          }
          const retire = (f: (() => void) | undefined) => {
            try {
              f?.()
            } catch {
              quarantined = true
            }
          }
          retire(disposeRelay)
          retire(unwatch)
          retire(surface?.destroy)
          if (startup) await afterStartup
          try {
            await worker?.dispose()
          } catch {
            quarantined = true
          } finally {
            if (active === dispose) active = undefined
          }
          if (quarantined) {
            if (!closing) {
              try {
                deps.reportUncertainCleanup(language)
              } catch {
                /* Keep the lease quarantined. */
              }
            }
            throw new Error('Terminal cleanup was not confirmed')
          }
        })
        void disposal.then(released, uncertain)
        return disposal
      }
      function invalidate() {
        void dispose().catch(() => {})
      }
      function current() {
        return !invalidated && !closing && lease.valid() && !!surface?.observe()
      }
      active = dispose
      try {
        unwatch = lease.watch(invalidate)
        if (invalidated) return { result: 'unavailable' }
        surface = await openTerminalSurface({
          Window: deps.Window,
          partition: deps.partition,
          preload: deps.files.preload,
          projectRevision: lease.revision,
          configuredProjectName: lease.project.name,
          language,
          signal: lease.signal,
          invalidated: invalidate,
        })
        if (!current()) {
          surface.destroy()
          return { result: 'unavailable' }
        }
        worker = (deps.startWorker ?? spawnTerminal)(deps.files, pin, epoch)
        worker.onExit(invalidate)
        if (!(await worker.ready()) || !worker.input || !worker.output || !current())
          return { result: 'unavailable' }
        disposeRelay = bindTerminalRelay({
          generation: epoch,
          port: surface.takePort(deps.MessageChannel, epoch),
          toChild: worker.input,
          fromChild: worker.output,
          current,
          invalidate,
        })
        if (!current()) return { result: 'unavailable' }
        surface.show()
        if (!current()) return { result: 'unavailable' }

        opened = true
        return { result: 'opened', disposed }
      } catch (error) {
        if (
          (error instanceof TerminalRelaySetupError ||
            error instanceof TerminalSurfaceSetupError) &&
          error.cleanupFailed
        )
          quarantined = true
        return { result: 'unavailable' }
      } finally {
        startup = false
        startupDone()
        if (!opened) {
          try {
            await dispose()
          } catch {
            /* Quarantine has already been recorded. */
          }
        }
      }
    },
  })
  return {
    intent,
    async shutdown() {
      closing = true
      shutdownSignal.abort()
      await active?.().catch(() => {})
    },
  }
}
