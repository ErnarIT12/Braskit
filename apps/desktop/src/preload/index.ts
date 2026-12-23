/// <reference lib="dom" />
import { contextBridge, ipcRenderer } from 'electron'
// Types only: a run-time import would bundle the whole contracts package, with its schema
// library, into a script that runs with extra privileges.
import type { BraskitBridge, GitHubReadRequest, GitHubReadResult } from '@braskit/contracts'
import { terminalNonce } from '../terminal/terminal-document.ts'
import {
  terminalDocumentChannel,
  terminalPackagedArg,
  terminalRequestChannel,
} from '../terminal/terminal-wire.ts'
import { GITHUB_DOCUMENT, GITHUB_PACKAGED_ARG, IPC } from '../shared/ipc-channels.ts'
function boundedString(value: unknown, limit: number): string | undefined {
  return typeof value === 'string' && value.length <= limit ? value : undefined
}

let githubNonce: string | undefined
const githubPackaged = process.argv.includes(GITHUB_PACKAGED_ARG)
if (githubPackaged) {
  ipcRenderer.on(GITHUB_DOCUMENT, (_event, nonce: unknown) => {
    githubNonce = boundedString(nonce, 36)
  })
}

const terminalPackaged = process.isMainFrame && process.argv.includes(terminalPackagedArg)
let terminalEpoch: string | undefined
if (terminalPackaged) {
  ipcRenderer.once(terminalDocumentChannel, (_event, nonce: unknown) => {
    if (typeof nonce === 'string' && terminalNonce.test(nonce)) terminalEpoch = nonce
  })
  globalThis.addEventListener(
    'pagehide',
    () => {
      terminalEpoch = undefined
    },
    { once: true },
  )
}

const bridge: BraskitBridge = {
  // Typed as the contracts' bridge version, so a new version fails type checking here.
  version: 1,
  platform:
    process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux',
  // Only what the main process understands crosses over, whatever the page passes in.
  connection: (options) =>
    ipcRenderer.invoke(IPC.connection, options?.refresh === true ? { refresh: true } : undefined),
  storage: {
    get: (key) => ipcRenderer.invoke(IPC.storageGet, key),
    set: (key, value) => ipcRenderer.invoke(IPC.storageSet, key, value),
  },
  dialog: { pickFolder: () => ipcRenderer.invoke(IPC.pickFolder) },
  ...(terminalPackaged && {
    terminal: {
      async request(language) {
        try {
          if (!terminalEpoch || (language !== 'en' && language !== 'ru')) return 'unavailable'
          const reply: unknown = await ipcRenderer.invoke(
            terminalRequestChannel,
            terminalEpoch,
            language,
          )
          return reply === 'opened' || reply === 'declined' || reply === 'busy'
            ? reply
            : 'unavailable'
        } catch {
          return 'unavailable'
        }
      },
    },
  }),
  ...(githubPackaged && {
    github: {
      readPage: async (request: GitHubReadRequest): Promise<GitHubReadResult> =>
        githubNonce === undefined
          ? { kind: 'unavailable' }
          : ipcRenderer.invoke(IPC.githubRead, githubNonce, {
              requestId: boundedString(request?.requestId, 36),
              repository: boundedString(request?.repository, 140),
              list: boundedString(request?.list, 6),
              filter: boundedString(request?.filter, 6),
              page: typeof request?.page === 'number' ? request.page : undefined,
              language: boundedString(request?.language, 2),
            }),
      cancel: async (requestId: string) => {
        if (githubNonce !== undefined)
          await ipcRenderer.invoke(IPC.githubCancel, githubNonce, boundedString(requestId, 36))
      },
      clear: async () => {
        if (githubNonce !== undefined) await ipcRenderer.invoke(IPC.githubClear, githubNonce)
      },
    },
  }),
}
contextBridge.exposeInMainWorld('braskit', bridge)
