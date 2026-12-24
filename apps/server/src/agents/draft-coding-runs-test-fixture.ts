import {
  DRAFT_CODING_PROVIDER_ID,
  PROJECTS_COLLECTION,
  Project,
  type Timers,
} from '@braskit/contracts'
import type { RpcConnectionLifetime } from '@braskit/rpc'
import { vi } from 'vitest'
import type {
  DraftCodingProvider,
  DraftCodingReadTicket,
  DraftCodingBeginResult,
  DraftCodingProposalResult,
} from './draft-coding-provider.ts'
import { createDraftCodingRuns } from './draft-coding-runs.ts'

export const projectId = '00000000-0000-4000-8000-000000000001'
export const otherProject = '00000000-0000-4000-8000-000000000002'
export const runId = '00000000-0000-4000-8000-000000000003'
export const secondId = '00000000-0000-4000-8000-000000000004'
const time = '2026-01-01T00:00:00.000Z'
export const ticket: DraftCodingReadTicket = Object.freeze({ kind: 'draft-coding-read-ticket' })
export const readUsage = { kind: 'reported', inputTokens: 11, outputTokens: 2 } as const
export const proposalUsage = { kind: 'reported', inputTokens: 19, outputTokens: 4 } as const
export const readResult: DraftCodingBeginResult = { ticket, usage: readUsage }
export function proposalResult(oldText = 'old', newText = 'new'): DraftCodingProposalResult {
  return { proposal: { oldText, newText }, usage: proposalUsage }
}

export function owner() {
  let alive = true
  const listeners = new Set<() => void>()
  const connection: RpcConnectionLifetime = {
    isOpen: () => alive,
    onClose(listener) {
      if (!alive) {
        listener()
        return () => {}
      }
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
  return {
    connection,
    close() {
      alive = false
      const snapshot = Array.from(listeners)
      for (const listener of snapshot) listener()
      listeners.clear()
    },
  }
}

export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((ok, no) => {
    resolve = ok
    reject = no
  })
  return { promise, resolve, reject }
}
export function fixture(provider?: DraftCodingProvider | null, allowStart?: () => boolean) {
  let now = 100
  let committed = true
  const rows = new Map<string, Project>(
    [projectId, otherProject].map((id) => [
      id,
      Project.parse({
        id,
        name: 'Synthetic',
        path: '/synthetic',
        pathKey: '/synthetic',
        addedAt: time,
        updatedAt: time,
        inspection: { status: 'ok', isGitRepo: false, inspectedAt: time },
      }),
    ]),
  )
  const handles = new Map<object, { at: number; callback: () => void }>()
  const timers: Timers = {
    setTimeout(callback, ms) {
      const handle = {}
      handles.set(handle, { at: now + ms, callback })
      return handle
    },
    clearTimeout(handle) {
      handles.delete(handle as object)
    },
  }
  const begin = vi.fn(async () => readResult)
  const propose = vi.fn(async () => proposalResult())
  const discard = vi.fn()
  const adapter: DraftCodingProvider = { id: DRAFT_CODING_PROVIDER_ID, begin, propose, discard }
  const storage = {
    get: vi.fn((collection: string, id: string) =>
      collection === PROJECTS_COLLECTION ? (rows.get(id) ?? null) : null,
    ),
  }
  const runs = createDraftCodingRuns({
    provider: provider === null ? undefined : (provider ?? adapter),
    storage,
    clock: { now: () => now },
    timers,
    isCommitted: () => committed,
    ...(allowStart ? { allowStart } : {}),
  })
  const link = owner()
  return {
    runs,
    begin,
    propose,
    discard,
    storage,
    rows,
    link,
    handles,
    now: (value: number) => {
      now = value
    },
    commit: (value: boolean) => {
      committed = value
    },
    advanceTime(ms: number) {
      now += ms
      for (const [key, task] of Array.from(handles)) {
        if (task.at > now) continue
        handles.delete(key)
        task.callback()
      }
    },
  }
}
export const input = {
  projectId,
  runId,
  sequence: 1,
  acknowledged: true as const,
  instruction: 'Replace this',
  approvedText: 'old',
}
export const rejected = { code: 'rejected' }
