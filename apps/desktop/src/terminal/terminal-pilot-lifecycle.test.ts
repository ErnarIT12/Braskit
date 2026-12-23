import { equal, ok } from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { realpathSync } from 'node:fs'
import { dirname } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import { registerTerminalRequest } from './terminal-electron.ts'
import { prepareLinuxTerminalPilot } from './linux-terminal-pilot.ts'
import type { WorkbenchSender } from './terminal-ownership.ts'

const linuxTest = process.platform === 'linux' ? test : test.skip
const turn = () => new Promise<void>((resolve) => setImmediate(resolve))
function latch() {
  let release = () => {}
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  return { wait, release }
}
type Options = {
  approval?: Promise<boolean>
  acquire?: Promise<void>
  load?: Promise<void>
  ready?: Promise<boolean>
  joined?: Promise<void>
  registered?: boolean
  badDocument?: boolean
  destroyFault?: boolean
  portCloseFault?: boolean
  releaseFault?: boolean
  unwatchFault?: boolean
  portStartFault?: boolean
  joinFault?: boolean
}
function harness(opts: Options = {}) {
  type Setup = Parameters<typeof prepareLinuxTerminalPilot>[0]
  // Only stat/pin this existing source directory. The injected worker is
  // two in-memory streams. No shell, PTY, writes, account or provider.
  const folder = realpathSync(dirname(fileURLToPath(import.meta.url)))
  const frame = {}
  let sender: WorkbenchSender = {
    contents: {},
    frame,
    mainFrame: frame,
    documentEpoch: {},
    url: 'braskit://app/index.html',
    focused: true,
  }
  const observers = new Set<() => void>()
  const revoke = { project() {}, window() {} }
  const s = {
    pick: 0,
    resolve: 0,
    consent: 0,
    window: 0,
    load: 0,
    transfers: 0,
    shows: 0,
    starts: 0,
    stops: 0,
    joins: 0,
    released: 0,
    destroyed: 0,
    notices: 0,
  }
  const partition = {
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    on() {},
    webRequest: { onBeforeRequest() {} },
    protocol: { handle() {} },
  } as unknown as Setup['partition']
  class Surface extends EventEmitter {
    gone = false
    page = { url: '' }
    webContents = Object.assign(new EventEmitter(), {
      session: partition,
      mainFrame: this.page,
      isDestroyed: () => this.gone,
      setWindowOpenHandler() {},
      postMessage: () => {
        s.transfers++
      },
    })
    constructor() {
      super()
      s.window++
      revoke.window = () => {
        this.webContents.emit('did-start-navigation')
      }
    }
    async loadURL(url: string) {
      s.load++
      await opts.load
      this.page.url = opts.badDocument ? url + '#replaced' : url
    }
    isDestroyed() {
      return this.gone
    }
    destroy() {
      if (this.gone) return
      this.gone = true
      s.destroyed++
      this.emit('closed')
      if (opts.destroyFault) throw Error('fixture uncertain destroy')
    }
    show() {
      s.shows++
    }
  }
  class Port extends EventEmitter {
    start() {
      if (opts.portStartFault) throw Error('fixture relay failed to start')
    }
    postMessage() {}
    close() {
      if (opts.portCloseFault) throw Error('fixture uncertain port close')
    }
  }
  class Ports {
    port1 = new Port()
    port2 = new Port()
  }
  const pilot = prepareLinuxTerminalPilot({
    files: { node: '', worker: '', supervisor: '', preload: '', assets: new Map() },
    nativeOwner: () =>
      ({ isFocused: () => sender.focused }) as unknown as ReturnType<Setup['nativeOwner']>,
    currentWorkbench: () => sender,
    watchWorkbench(f) {
      observers.add(f)
      return () => {
        observers.delete(f)
        if (opts.unwatchFault) throw Error('fixture uncertain unsubscribe')
      }
    },
    partition,
    Window: Surface as unknown as Setup['Window'],
    MessageChannel: Ports as unknown as Setup['MessageChannel'],
    dialog: {
      async showOpenDialog() {
        s.pick++
        return { canceled: false, filePaths: [folder] }
      },
      async showMessageBox() {
        s.consent++
        return { response: (await (opts.approval ?? true)) ? 1 : 0, checkboxChecked: false }
      },
    } as unknown as Setup['dialog'],
    projects: () => ({
      ready: () => true,
      close() {},
      async acquireNativeFolder(path, invalidate) {
        s.resolve++
        await opts.acquire
        if (path !== folder || opts.registered === false) return undefined
        let live = true
        revoke.project = () => {
          live = false
          invalidate()
        }
        return {
          project: { id: 'test', name: 'test', canonicalRoot: folder },
          revision: {},
          valid: () => live,
          release() {
            live = false
            s.released++
            if (opts.releaseFault) throw Error('fixture uncertain release')
          },
        }
      },
    }),
    startWorker() {
      s.starts++
      return {
        input: new PassThrough(),
        output: new PassThrough(),
        onExit() {},
        stop() {
          s.stops++
        },
        async dispose() {
          s.joins++
          await opts.joined
          if (opts.joinFault) throw Error('fixture uncertain worker join')
        },
        async ready() {
          return await (opts.ready ?? true)
        },
      }
    },
    language: 'en',
    trustedWorkbenchUrl: sender.url,
    reportUncertainCleanup() {
      s.notices++
    },
  })
  ok(pilot.intent)
  const intent = pilot.intent
  return {
    s,
    stop: () => pilot.shutdown(),
    open: (who = sender) => intent.request(who),
    sender: () => sender,
    revoke: () => revoke.project(),
    navigateTerminal: () => revoke.window(),
    change(patch: Partial<WorkbenchSender>) {
      sender = { ...sender, ...patch }
      for (const f of observers) f()
    },
  }
}

linuxTest('real pilot refuses wrong document and unregistered folder before consent', async () => {
  const h = harness({ registered: false })
  try {
    for (const change of [
      { contents: {} },
      { frame: {} },
      { documentEpoch: {} },
      { focused: false },
      { url: h.sender().url + '?other' },
    ]) {
      equal(await h.open({ ...h.sender(), ...change }), 'unavailable')
    }
    equal(h.s.pick, 0)
    equal(await h.open(), 'unavailable')
    equal(h.s.resolve, 1)
    equal(h.s.consent, 0)
    equal(h.s.starts, 0)
  } finally {
    await h.stop()
  }
})

linuxTest(
  'resolve and consent precede any worker or window; cancel leaves no allocation',
  async () => {
    const h = harness({ approval: Promise.resolve(false) })
    try {
      equal(await h.open(), 'declined')
      equal(h.s.resolve, 1)
      equal(h.s.consent, 1)
      equal(h.s.window, 0)
      equal(h.s.starts, 0)
      equal(h.s.released, 1)
    } finally {
      await h.stop()
    }
  },
)

for (const reason of ['reload', 'project'] as const) {
  linuxTest('pending real consent cannot authorize after ' + reason, async () => {
    const gate = latch()
    const h = harness({ approval: gate.wait.then(() => true) })
    try {
      const open = h.open()
      await turn()
      equal(h.s.consent, 1)
      equal(await h.open(), 'busy')
      if (reason === 'reload') h.change({ documentEpoch: {} })
      else h.revoke()
      gate.release()
      equal(await open, 'unavailable')
      equal(h.s.window, 0)
      equal(h.s.starts, 0)
      equal(h.s.released, 1)
    } finally {
      gate.release()
      await h.stop()
    }
  })
}

linuxTest('blur during real registry resolution does not present a native consent', async () => {
  const gate = latch()
  const h = harness({ acquire: gate.wait })
  try {
    const open = h.open()
    await turn()
    equal(h.s.resolve, 1)
    h.change({ focused: false })
    gate.release()
    equal(await open, 'unavailable')
    equal(h.s.consent, 0)
    equal(h.s.window, 0)
  } finally {
    gate.release()
    await h.stop()
  }
})

linuxTest('wrong dedicated URL never starts the actual worker adapter', async () => {
  const h = harness({ badDocument: true })
  try {
    equal(await h.open(), 'unavailable')
    equal(h.s.destroyed, 1)
    equal(h.s.starts, 0)
    equal(h.s.transfers, 0)
  } finally {
    await h.stop()
  }
})

linuxTest(
  'real pilot waits for an already-allocated starting worker on shutdown and never transfers its port',
  async () => {
    const ready = latch(),
      joined = latch()
    const h = harness({ ready: ready.wait.then(() => true), joined: joined.wait })
    try {
      const open = h.open()
      await turn()
      equal(h.s.starts, 1)
      equal(h.s.transfers, 0)
      let done = false
      const stop = h.stop().then(() => {
        done = true
      })
      await turn()
      equal(h.s.stops, 1)
      equal(done, false)
      ready.release()
      await turn()
      equal(h.s.joins, 1)
      equal(done, false)
      joined.release()
      await stop
      equal(await open, 'unavailable')
      equal(h.s.transfers, 0)
      equal(h.s.shows, 0)
      equal(h.s.released, 1)
      equal(await h.open(), 'unavailable')
    } finally {
      ready.release()
      joined.release()
      await h.stop()
    }
  },
)

linuxTest('late window that throws on destroy remains retired across shutdown', async () => {
  const loaded = latch()
  const h = harness({ load: loaded.wait, destroyFault: true })
  try {
    const open = h.open()
    await turn()
    equal(h.s.load, 1)
    let returned = false
    const stop = h.stop().then(() => {
      returned = true
    })
    await turn()
    equal(returned, false)
    loaded.release()
    await stop
    equal(await open, 'unavailable')
    equal(h.s.destroyed, 1)
    equal(h.s.starts, 0)
    equal(h.s.transfers, 0)
  } finally {
    loaded.release()
    await h.stop()
  }
})

for (const fault of ['none', 'window', 'relay', 'release', 'unwatch', 'window+unwatch'] as const) {
  linuxTest('active project retirement joins exactly once; cleanup ' + fault, async () => {
    const gate = latch()
    const h = harness({
      joined: gate.wait,
      destroyFault: fault === 'window' || fault === 'window+unwatch',
      unwatchFault: fault === 'unwatch' || fault === 'window+unwatch',
      portCloseFault: fault === 'relay',
      releaseFault: fault === 'release',
    })
    try {
      equal(await h.open(), 'opened')
      equal(h.s.transfers, 1)
      equal(h.s.shows, 1)
      h.change({ focused: false })
      await turn()
      equal(h.s.stops, 0)
      h.change({ focused: true })
      equal(await h.open(), 'busy')
      h.revoke()
      await turn()
      equal(h.s.stops, 1)
      equal(h.s.joins, 1)
      equal(h.s.destroyed, 1)
      equal(h.s.released, 0)
      equal(await h.open(), 'busy')
      gate.release()
      await turn()
      equal(h.s.released, 1)
      if (fault === 'none') {
        equal(await h.open(), 'opened')
        equal(h.s.transfers, 2)
      } else {
        equal(await h.open(), 'unavailable')
        equal(h.s.pick, 1)
      }
    } finally {
      gate.release()
      await h.stop()
    }
  })
}

test('no verified runtime cannot register a launch channel', () => {
  let registrations = 0
  equal(
    registerTerminalRequest(
      {
        handle() {
          registrations++
        },
        removeHandler() {},
      },
      () => undefined,
      undefined,
    ),
    undefined,
  )
  equal(registrations, 0)
})

for (const fault of ['worker join', 'relay start'] as const) {
  linuxTest('startup failure obtains one joined worker before quarantine: ' + fault, async () => {
    const gate = latch()
    const h = harness({
      ready: Promise.resolve(fault !== 'worker join'),
      joined: gate.wait,
      joinFault: fault === 'worker join',
      portStartFault: fault === 'relay start',
      portCloseFault: fault === 'relay start',
    })
    try {
      let settled = false
      const open = h.open().then((v) => {
        settled = true
        return v
      })
      await turn()
      equal(h.s.joins, 1)
      equal(h.s.stops, 1)
      equal(settled, false)
      equal(h.s.shows, 0)
      equal(await h.open(), 'busy')
      gate.release()
      equal(await open, 'unavailable')
      equal(await h.open(), 'unavailable')
      equal(h.s.pick, 1)
      equal(h.s.notices, 1)
    } finally {
      gate.release()
      await h.stop()
    }
  })
}

linuxTest(
  'navigation of an active dedicated window retires the old port and allows a fresh generation',
  async () => {
    const h = harness()
    try {
      equal(await h.open(), 'opened')
      h.navigateTerminal()
      h.navigateTerminal()
      await turn()
      equal(h.s.joins, 1)
      equal(h.s.destroyed, 1)
      equal(h.s.released, 1)
      equal(await h.open(), 'opened')
      equal(h.s.transfers, 2)
      equal(h.s.shows, 2)
    } finally {
      await h.stop()
    }
  },
)
