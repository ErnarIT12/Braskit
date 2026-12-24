import type { ClientSession } from '@braskit/client-core'
import {
  cancelParallelDraftCoding,
  validDraftCodingInstruction,
  validDraftCodingText,
  type DraftCodingStageUsage,
  type Project,
} from '@braskit/contracts'
import {
  writableCodingConnection,
  type OpenCodingConnection,
} from '../local-file/draft-coding-common.ts'

export const seats = ['a', 'b'] as const
export type Seat = (typeof seats)[number]
export type Form = {
  text: string
  tasks: Record<Seat, string>
  consents: Record<Seat, boolean>
}
export function emptyForm(): Form {
  return { text: '', tasks: { a: '', b: '' }, consents: { a: false, b: false } }
}
export function validForm(form: Form) {
  return (
    validDraftCodingText(form.text) &&
    form.tasks.a.trim() !== form.tasks.b.trim() &&
    seats.every((s) => validDraftCodingInstruction(form.tasks[s]) && form.consents[s])
  )
}
export type Worker = {
  phase:
    | 'starting'
    | 'awaiting'
    | 'advancing'
    | 'proposal'
    | 'unavailable'
    | 'uncertain'
    | 'stopped'
  proposal: string | null
  first: DraftCodingStageUsage | null
  second: DraftCodingStageUsage | null
}
export function starting(): Worker {
  return { phase: 'starting', proposal: null, first: null, second: null }
}
export const outstanding = (w: Worker) =>
  w.phase === 'starting' ||
  w.phase === 'awaiting' ||
  w.phase === 'advancing' ||
  w.phase === 'uncertain'

export type Group = {
  id: string
  sent: boolean
  connection: OpenCodingConnection
  form: Form
  workers: Record<Seat, Worker>
  stopped: Set<Seat>
}
export type Workspace = {
  client: ClientSession
  connection: OpenCodingConnection
  current(): boolean
  local(): boolean
  permits(): boolean
  contains(source: HTMLElement): boolean
}
export type Entry = { project: Project; number: number; revoke: (() => void) | null }

/** Requests cancellation only on the captured physical connection. Never reconnects, retries or claims a refund. */
export function stopWorkers(client: ClientSession, run: Group, requested: Seat | 'all') {
  const targets = seats.filter(
    (s) =>
      (requested === 'all' || requested === s) &&
      !run.stopped.has(s) &&
      outstanding(run.workers[s]),
  )
  if (!targets.length) return
  for (const s of targets) {
    run.stopped.add(s)
    run.workers[s].phase = 'stopped'
  }
  if (!run.sent || client.connection.getState() !== run.connection) return
  // An RPC accessor can synchronously drop and restore even the same displayed open state.
  // A cancellation is never a grant to send on the replacement physical connection.
  let intact = true
  let off: (() => void) | undefined
  try {
    off = client.connection.subscribe(() => {
      intact = false
    })
    const rpc = client.rpc,
      call = rpc.call
    if (
      client.connection.getState() !== run.connection ||
      !writableCodingConnection(run.connection) ||
      !intact
    )
      return
    void Promise.resolve(
      Reflect.apply(call, rpc, [
        cancelParallelDraftCoding,
        { groupId: run.id, slot: targets.length === 2 ? 'all' : targets[0] },
      ]),
    ).catch(() => {})
  } catch {
    /* No automatic retry. */
  } finally {
    off?.()
  }
}
