import { deepEqual, equal, match } from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'vitest'
import { resources } from '@braskit/i18n'
import { prepareLinuxTerminalPilot } from './linux-terminal-pilot.ts'
import { registerTerminalRequest, terminalProjectDisplayName } from './terminal-electron.ts'
import type { WorkbenchSender } from './terminal-ownership.ts'

const linuxTest = process.platform === 'linux' ? test : test.skip

for (const phase of ['port transfer', 'listener setup', 'document observation'] as const) {
  linuxTest('actual pilot quarantines uncertain cleanup after ' + phase, async () => {
    type Setup = Parameters<typeof prepareLinuxTerminalPilot>[0]
    const folder = mkdtempSync(join(realpathSync(tmpdir()), 'braskit-terminal-ownership-'))
    const frame = {}
    const owner: WorkbenchSender = {
      contents: {},
      frame,
      mainFrame: frame,
      documentEpoch: {},
      focused: true,
      url: 'braskit://app/index.html',
    }
    const partition = {
      setPermissionRequestHandler() {},
      setPermissionCheckHandler() {},
      on() {},
      webRequest: { onBeforeRequest() {} },
      protocol: { handle() {} },
    } as unknown as Setup['partition']
    let loadedUrl = ''
    let destroyed = false
    let stops = 0
    let joins = 0
    let picks = 0
    let starts = 0
    let notices = 0
    let closedRemote = 0
    let windowTitle = ''
    let destroyAttempts = 0
    let consentDetails = ''
    let rendererMetadata: unknown
    class FailingPortTransfer extends EventEmitter {
      constructor(options: { title: string }) {
        super()
        windowTitle = options.title
      }
      readonly webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {
          if (phase === 'listener setup') throw new Error('injected listener setup failure')
        },
        session: partition,
        get mainFrame() {
          return pageFrame
        },
        isDestroyed: () => destroyed,
        postMessage(_channel: string, value: unknown) {
          rendererMetadata = value
          throw new Error('injected failed port transfer')
        },
      })
      async loadURL(url: string) {
        loadedUrl = phase === 'document observation' ? '' : url
      }
      isDestroyed() {
        return destroyed
      }
      destroy() {
        destroyAttempts++
        if (phase !== 'port transfer') throw new Error('injected window cleanup failure')
        destroyed = true
        this.emit('closed')
      }
      show() {
        throw new Error('must not show')
      }
    }
    const pageFrame = {
      get url() {
        return loadedUrl
      },
    }
    class PartialPortCleanup {
      readonly port1 = {
        close() {
          throw new Error('injected failed close')
        },
      }
      readonly port2 = {
        close() {
          closedRemote++
        },
      }
    }
    try {
      const pilot = prepareLinuxTerminalPilot({
        files: { node: '', worker: '', supervisor: '', preload: '', assets: new Map() },
        currentWorkbench: () => owner,
        watchWorkbench: () => () => {},
        nativeOwner: () =>
          ({ isFocused: () => true }) as unknown as ReturnType<Setup['nativeOwner']>,
        partition,
        Window: FailingPortTransfer as unknown as Setup['Window'],
        MessageChannel: PartialPortCleanup as unknown as Setup['MessageChannel'],
        dialog: {
          async showOpenDialog() {
            picks++
            return { canceled: false, filePaths: [folder] }
          },
          async showMessageBox(_window: unknown, options: { detail: string }) {
            consentDetails = options.detail
            return { response: 1, checkboxChecked: false }
          },
        } as unknown as Setup['dialog'],
        projects: () => ({
          ready: () => true,
          close() {},
          async acquireNativeFolder() {
            return {
              project: { id: 'fixture', name: 'fixture\u202e display', canonicalRoot: folder },
              revision: {},
              valid: () => true,
              release() {},
            }
          },
        }),
        startWorker() {
          starts++
          return {
            input: new PassThrough(),
            output: new PassThrough(),
            stop() {
              stops++
            },
            async dispose() {
              joins++
            },
            async ready() {
              return true
            },
            onExit() {},
          }
        },
        reportUncertainCleanup() {
          notices++
        },
        trustedWorkbenchUrl: owner.url,
        language: 'en',
      })
      equal(await pilot.intent?.request(owner, 'ru'), 'unavailable')
      const copy = resources.ru.translation.shell.terminalWindow
      equal(windowTitle, copy.title)
      equal(consentDetails.startsWith(folder + '\n\n'), true)
      equal(consentDetails.includes(copy.risk), true)
      const expectedWorker = phase === 'port transfer' ? 1 : 0
      if (phase === 'port transfer')
        deepEqual(rendererMetadata, {
          generation: 1,
          language: 'ru',
          project: 'fixture⟦U+202E⟧ display',
        })
      else equal(rendererMetadata, undefined)
      equal(stops, expectedWorker)
      equal(joins, expectedWorker)
      equal(closedRemote, expectedWorker)
      equal(destroyAttempts, 1)
      equal(notices, 1)
      equal(await pilot.intent?.request(owner), 'unavailable')
      equal(picks, 1)
      equal(starts, expectedWorker)
      await pilot.shutdown()
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
}

test('project display name rejects path-shaped strings and bounds visible names', () => {
  equal(terminalProjectDisplayName('/home/private/project'), undefined)
  equal(terminalProjectDisplayName('C:\\Users\\Private'), undefined)
  equal(terminalProjectDisplayName('   '), undefined)
  equal(terminalProjectDisplayName('  Named project  '), 'Named project')
  match(terminalProjectDisplayName('A'.repeat(90)) ?? '', /^A{80}\.\.\.$/)
})

test('the trusted terminal request forwards only EN/RU preference and never changes owner checks', async () => {
  type Register = Parameters<typeof registerTerminalRequest>
  type SenderEvent = Parameters<Register[1]>[0]
  const frame = {}
  const owner: WorkbenchSender = {
    contents: {},
    documentEpoch: {},
    frame,
    mainFrame: frame,
    url: 'braskit://app/index.html',
    focused: true,
  }
  let handle: ((event: SenderEvent, ...values: unknown[]) => Promise<unknown>) | undefined
  const requests: (string | undefined)[] = []
  registerTerminalRequest(
    {
      handle(_channel, invoke) {
        handle = invoke
      },
      removeHandler() {},
    },
    (_event, nonce) => (nonce === 'accepted' ? owner : undefined),
    {
      async request(_sender, language) {
        requests.push(language)
        return 'opened'
      },
    },
  )
  const sender = {} as SenderEvent
  equal(await handle?.(sender, 'accepted', 'ru'), 'opened')
  equal(await handle?.(sender, 'accepted', 'zh'), 'unavailable')
  equal(await handle?.(sender, 'accepted', { language: 'ru' }), 'unavailable')
  equal(await handle?.(sender, 'stale', 'en'), 'unavailable')
  equal(await handle?.(sender, 'accepted', 'en', 'unexpected'), 'unavailable')
  deepEqual(requests, ['ru'])
})
