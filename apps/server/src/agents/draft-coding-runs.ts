import {
  DRAFT_CODING_PROVIDER_ID,
  DraftCodingProposal,
  PROJECTS_COLLECTION,
  Project,
  type Clock,
  type CollectionOp,
  type DraftCodingStartInput,
  type DraftCodingStatus,
  type Timers,
} from '@braskit/contracts'
import type { ReadModel } from '@braskit/core'
import { RpcFailure, type RpcConnectionLifetime } from '@braskit/rpc'
import type { DraftCodingProvider, DraftCodingReadTicket } from './draft-coding-provider.ts'

export const DRAFT_CODING_STAGE_MS = 24_000
export const DRAFT_CODING_CONFIRM_MS = 60_000
export const DRAFT_CODING_CONNECTION_LIMIT = 256

type Owner = RpcConnectionLifetime
type Phase = 'begin' | 'awaiting' | 'propose'
type Run = {
  owner: Owner
  projectId: string
  runId: string
  approvedText: string
  phase: Phase
  abort: AbortController
  ticket: DraftCodingReadTicket | null
  deadline: number
  timer: { revision: object; handle: unknown } | null
  offClose: (() => void) | null
}
type History = { sequence: number; ids: Set<string> }
// Keep only observation scope while an aborted raw operation drains; never its text,
// ticket or run identifier. Revoking status visibility must not release the busy lease.
type Busy = { owner: Owner; projectId: string; visible: boolean }

function refused() {
  // Provider, project, connection and protocol failures are never logged or returned with raw data.
  return new RpcFailure('rejected', 'Draft Coding request could not be completed.')
}

/** One in-memory run only; never a core command, event, effect, transcript, or persisted payload. */
export function createDraftCodingRuns({
  provider,
  storage,
  clock,
  timers,
  isCommitted,
}: {
  provider: DraftCodingProvider | undefined
  storage: Pick<ReadModel, 'get'>
  clock: Clock
  timers: Timers
  isCommitted(): boolean
}) {
  const history = new WeakMap<Owner, History>()
  let active: Run | null = null
  let busy: Busy | null = null
  let closed = false
  let lastClock = -Infinity

  function discard(ticket: DraftCodingReadTicket | null) {
    if (!ticket) return
    try {
      provider?.discard(ticket)
    } catch {
      // A provider adapter cannot interrupt server cleanup or publish its internals.
    }
  }

  function stopTimer(run: Run) {
    const timer = run.timer
    run.timer = null
    if (timer) timers.clearTimeout(timer.handle)
  }

  function retire(run: Run) {
    if (active !== run) return
    active = null
    const ticket = run.ticket
    run.ticket = null
    run.approvedText = ''
    const off = run.offClose
    run.offClose = null
    try {
      stopTimer(run)
    } catch {
      /* A timer cannot prevent retirement. */
    }
    try {
      off?.()
    } catch {
      /* A failed unsubscribe cannot preserve a run. */
    }
    try {
      run.abort.abort()
    } finally {
      discard(ticket)
    }
  }

  function now(): number {
    const value = clock.now()
    if (!Number.isFinite(value) || value < lastClock) {
      if (active) retire(active)
      throw refused()
    }
    lastClock = value
    return value
  }

  function registered(projectId: string): boolean {
    try {
      if (!isCommitted()) return false
      const project = Project.safeParse(storage.get(PROJECTS_COLLECTION, projectId))
      return (
        project.success && project.data.id === projectId && project.data.inspection.status === 'ok'
      )
    } catch {
      return false
    }
  }

  function current(run: Run, phase: Phase): boolean {
    if (active !== run || closed || run.phase !== phase) return false
    try {
      if (
        !run.owner.isOpen() ||
        now() >= run.deadline ||
        !registered(run.projectId) ||
        run.abort.signal.aborted
      ) {
        retire(run)
        return false
      }
      return active === run
    } catch {
      retire(run)
      return false
    }
  }

  function arm(run: Run, phase: Phase, duration: number) {
    stopTimer(run)
    run.phase = phase
    run.deadline = now() + duration
    const revision = {}
    function schedule(delay: number) {
      const handle = timers.setTimeout(() => {
        if (active !== run || run.timer?.revision !== revision) return
        try {
          const remaining = run.deadline - now()
          if (remaining <= 0 || !run.owner.isOpen()) retire(run)
          else schedule(remaining)
        } catch {
          retire(run)
        }
      }, delay)
      run.timer = { revision, handle }
    }
    schedule(duration)
  }

  function consume(owner: Owner, input: DraftCodingStartInput) {
    if (!owner.isOpen()) throw refused()
    let record = history.get(owner)
    if (!record) {
      record = { sequence: 0, ids: new Set() }
      history.set(owner, record)
    }
    if (input.sequence <= record.sequence) throw refused()
    // Consume even rejected or busy attempts; no duplicate start can cause another provider call.
    record.sequence = input.sequence
    if (record.ids.size >= DRAFT_CODING_CONNECTION_LIMIT || record.ids.has(input.runId))
      throw refused()
    record.ids.add(input.runId)
  }

  /** Cancellation returns promptly, but a provider that ignores abort cannot permit a new run. */
  async function operate<T, U>(
    run: Run,
    phase: Phase,
    exec: () => Promise<T>,
    settle: (value: T) => U,
  ): Promise<U> {
    if (busy || !current(run, phase)) throw refused()
    const operation: Busy = { owner: run.owner, projectId: run.projectId, visible: true }
    busy = operation
    let onAbort = () => {}
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(refused())
      run.abort.signal.addEventListener('abort', onAbort, { once: true })
      if (run.abort.signal.aborted) onAbort()
    })
    const result = Promise.resolve()
      .then(() => {
        if (!current(run, phase)) throw refused()
        return exec()
      })
      .then(settle)
      .catch(() => {
        retire(run)
        throw refused()
      })
      .finally(() => {
        if (busy === operation) busy = null
      })
    try {
      return await Promise.race([result, aborted])
    } finally {
      run.abort.signal.removeEventListener('abort', onAbort)
    }
  }

  async function start(input: DraftCodingStartInput, owner: Owner) {
    consume(owner, input)
    if (!provider || provider.id !== DRAFT_CODING_PROVIDER_ID || closed || active || busy)
      throw refused()
    if (!registered(input.projectId)) throw refused()
    const run: Run = {
      owner,
      projectId: input.projectId,
      runId: input.runId,
      approvedText: input.approvedText,
      phase: 'begin',
      abort: new AbortController(),
      ticket: null,
      deadline: 0,
      timer: null,
      offClose: null,
    }
    active = run
    try {
      arm(run, 'begin', DRAFT_CODING_STAGE_MS)
      run.offClose = owner.onClose(() => retire(run))
      if (active !== run) throw refused()
      await operate(
        run,
        'begin',
        () =>
          provider.begin({
            instruction: input.instruction,
            approvedText: input.approvedText,
            signal: run.abort.signal,
          }),
        (ticket) => {
          if (!current(run, 'begin')) {
            discard(ticket)
            throw refused()
          }
          // Transfer the returned ticket into the run before the public RPC can settle.
          if (!ticket || ticket.kind !== 'draft-coding-read-ticket') {
            discard(ticket)
            throw refused()
          }
          run.ticket = ticket
          arm(run, 'awaiting', DRAFT_CODING_CONFIRM_MS)
        },
      )
      if (!current(run, 'awaiting') || !run.ticket) throw refused()
      return { kind: 'read_requested' as const, runId: run.runId }
    } catch {
      retire(run)
      throw refused()
    }
  }

  async function advance(runId: string, owner: Owner) {
    const run = active
    if (
      !provider ||
      !run ||
      run.runId !== runId ||
      run.owner !== owner ||
      busy ||
      !current(run, 'awaiting')
    )
      throw refused()
    const ticket = run.ticket
    if (!ticket) {
      retire(run)
      throw refused()
    }
    try {
      // Consume the next stage synchronously before invoking the provider.
      arm(run, 'propose', DRAFT_CODING_STAGE_MS)
      const proposal = await operate(
        run,
        'propose',
        () => provider.propose({ ticket, signal: run.abort.signal }),
        (value) => {
          if (!current(run, 'propose')) throw refused()
          const parsed = DraftCodingProposal.safeParse(value)
          if (!parsed.success || parsed.data.oldText !== run.approvedText) throw refused()
          return parsed.data
        },
      )
      if (!current(run, 'propose')) throw refused()
      retire(run)
      return { kind: 'proposal' as const, runId, ...proposal }
    } catch {
      retire(run)
      throw refused()
    }
  }

  function status(projectId: string, owner: Owner): DraftCodingStatus {
    if (
      closed ||
      provider?.id !== DRAFT_CODING_PROVIDER_ID ||
      !owner.isOpen() ||
      !registered(projectId)
    )
      return { kind: 'unavailable' }

    const run = active
    // Wrong owner/project is indistinguishable from no visible run. In particular,
    // do not even inspect its deadline or affect its authority.
    // Enforce only the already-due deadline or invalid scope, exactly as any stage check does.
    // A valid run is not advanced, cancelled or granted extra time by this read.
    if (run?.owner === owner && run.projectId === projectId && current(run, run.phase))
      return { kind: 'active', phase: run.phase }

    // current() may have retired an expired run. Its raw transport can still be
    // settling, but only the exact original registered scope may observe that.
    const operation = busy
    return operation?.owner === owner && operation.projectId === projectId && operation.visible
      ? { kind: 'draining' }
      : { kind: 'none' }
  }

  return {
    configured: () => !closed && provider?.id === DRAFT_CODING_PROVIDER_ID,
    status,
    start,
    advance,
    cancel(runId: string, owner: Owner) {
      const run = active
      if (!run || run.owner !== owner || run.runId !== runId || !owner.isOpen())
        return { cancelled: false }
      retire(run)
      return { cancelled: true }
    },
    committed({ ops }: { ops: readonly CollectionOp[] }) {
      const changed = (projectId: string) =>
        ops.some(
          (op) =>
            op.collection === PROJECTS_COLLECTION &&
            (op.op === 'remove' ? op.id : op.entity.id) === projectId,
        )
      // Even if the run was already cancelled, a changed/replaced registration
      // can never regain the status of its old draining operation.
      const operation = busy
      if (operation && changed(operation.projectId)) operation.visible = false
      const run = active
      if (run && changed(run.projectId)) retire(run)
    },
    close() {
      closed = true
      if (active) retire(active)
    },
  }
}
