import {
  DRAFT_CODING_PROVIDER_ID,
  DraftCodingProposal,
  DraftCodingStageUsage,
  DraftCodingStartInput,
  PROJECTS_COLLECTION,
  Project,
  type Clock,
  type CollectionOp,
  type ParallelDraftCodingSlot,
  type ParallelDraftCodingStartInput,
  type ParallelDraftCodingStatus,
  type ParallelDraftCodingWorkerPhase,
  type ParallelDraftCodingWorkerResult,
  type Timers,
} from '@braskit/contracts'
import type { ReadModel } from '@braskit/core'
import { RpcFailure, type RpcConnectionLifetime } from '@braskit/rpc'
import type { DraftCodingProvider } from './draft-coding-provider.ts'
import { createDraftCodingRuns, DRAFT_CODING_CONNECTION_LIMIT } from './draft-coding-runs.ts'

type Owner = RpcConnectionLifetime
type Worker = {
  runId: string
  phase: ParallelDraftCodingWorkerPhase
  pending: 'begin' | 'advance' | null
  cancelled: boolean
}
type Group = {
  owner: Owner
  projectId: string
  groupId: string
  workers: [Worker, Worker]
  pending: number
  revoked: boolean
  offClose: (() => void) | null
}

type History = { sequence: number; ids: Set<string> }
const unavailable = { kind: 'unavailable' as const }

function refused() {
  return new RpcFailure('rejected', 'Parallel Draft Coding request could not be completed.')
}

function transportAvailable(provider: DraftCodingProvider | undefined): boolean {
  try {
    return provider?.transportAvailable?.() === true
  } catch {
    return false
  }
}

function report(value: unknown) {
  const parsed = DraftCodingStageUsage.safeParse(value)
  return parsed.success ? parsed.data : unavailable
}

/** One bounded pair, two independent lanes. No durable dispatch, transcript or proposal storage. */
export function createParallelDraftCodingRuns({
  providers,
  storage,
  clock,
  timers,
  isCommitted,
  soloOccupied,
  newId,
}: {
  providers: readonly [DraftCodingProvider, DraftCodingProvider] | undefined
  storage: Pick<ReadModel, 'get'>
  clock: Clock
  timers: Timers
  isCommitted(): boolean
  soloOccupied(): boolean
  newId(): string
}) {
  const configured =
    providers?.[0] !== providers?.[1] &&
    providers?.[0].id === DRAFT_CODING_PROVIDER_ID &&
    providers?.[1].id === DRAFT_CODING_PROVIDER_ID &&
    typeof providers?.[0].transportAvailable === 'function' &&
    typeof providers?.[1].transportAvailable === 'function'
  const laneOptions = { storage, clock, timers, isCommitted }
  const lanes = [
    createDraftCodingRuns({ ...laneOptions, provider: configured ? providers?.[0] : undefined }),
    createDraftCodingRuns({ ...laneOptions, provider: configured ? providers?.[1] : undefined }),
  ] as const
  let group: Group | null = null
  let admission: { owner: Owner; projectId: string; groupId: string; revoked: boolean } | null =
    null
  let closed = false
  const history = new WeakMap<Owner, History>()

  function available() {
    return !!configured && !closed
  }

  function registered(projectId: string) {
    try {
      if (!isCommitted()) return false
      const parsed = Project.safeParse(storage.get(PROJECTS_COLLECTION, projectId))
      return (
        parsed.success && parsed.data.id === projectId && parsed.data.inspection.status === 'ok'
      )
    } catch {
      return false
    }
  }

  function live(g: Group) {
    const same = () => !closed && group === g && !g.revoked
    return same() && g.owner.isOpen() && registered(g.projectId) && g.owner.isOpen() && same()
  }

  function detach(g: Group) {
    const off = g.offClose
    g.offClose = null
    try {
      off?.()
    } catch {
      // A failed listener cleanup cannot preserve pair authority.
    }
  }

  function prune() {
    const g = group
    if (!g || g.pending !== 0 || lanes.some((lane) => lane.occupied())) return
    group = null
    detach(g)
  }

  function occupiedWithoutReservation() {
    prune()
    if (group || lanes.some((lane) => lane.occupied())) return true
    // A poisoned or uncertain raw transport still prevents a new admission.
    const unavailableTransport = !!configured && !providers?.every(transportAvailable)
    return unavailableTransport || group !== null || lanes.some((lane) => lane.occupied())
  }

  function occupied() {
    return admission !== null || occupiedWithoutReservation()
  }

  function consume(input: ParallelDraftCodingStartInput, owner: Owner) {
    let record = history.get(owner)
    if (!record) {
      record = { sequence: 0, ids: new Set() }
      history.set(owner, record)
    }
    if (input.sequence <= record.sequence) throw refused()
    record.sequence = input.sequence
    if (record.ids.size >= DRAFT_CODING_CONNECTION_LIMIT || record.ids.has(input.groupId))
      throw refused()
    record.ids.add(input.groupId)
  }

  function revoke(g: Group) {
    if (group !== g || g.revoked) return
    g.revoked = true
    detach(g)
    // On a connection close the lane's own retirement listener is authoritative.
    if (g.owner.isOpen()) {
      for (const i of [0, 1] as const) lanes[i].cancel(g.workers[i].runId, g.owner)
    }
  }

  function find(groupId: string, owner: Owner) {
    const g = group
    return g?.groupId === groupId && g.owner === owner && live(g) ? g : null
  }

  function reserve(input: ParallelDraftCodingStartInput, owner: Owner) {
    if (admission) throw refused()
    const reservation = {
      owner,
      projectId: input.projectId,
      groupId: input.groupId,
      revoked: false,
    }
    admission = reservation
    try {
      if (
        !available() ||
        occupiedWithoutReservation() ||
        soloOccupied() ||
        !lanes.every((lane) => lane.canAdmit()) ||
        !owner.isOpen() ||
        !registered(input.projectId) ||
        input.tasks[0].instruction.trim() === input.tasks[1].instruction.trim()
      )
        throw refused()

      const ids = [newId(), newId()] as const
      if (ids[0] === ids[1]) throw refused()
      // Validate both trusted internal lane requests before reserving or starting either.
      const inputs = [0, 1].map((i) =>
        DraftCodingStartInput.safeParse({
          projectId: input.projectId,
          runId: ids[i],
          sequence: input.sequence,
          acknowledged: true,
          instruction: input.tasks[i]?.instruction,
          approvedText: input.approvedText,
          reportUsage: true,
        }),
      )
      const first = inputs[0]
      const second = inputs[1]
      if (!first?.success || !second?.success) throw refused()
      const laneInputs = [first.data, second.data] as const
      const worker = (runId: string): Worker => ({
        runId,
        phase: 'begin',
        pending: 'begin',
        cancelled: false,
      })
      const g: Group = {
        owner,
        projectId: input.projectId,
        groupId: input.groupId,
        workers: [worker(ids[0]), worker(ids[1])],
        pending: 2,
        revoked: false,
        offClose: null,
      }
      if (
        !available() ||
        !owner.isOpen() ||
        !registered(g.projectId) ||
        soloOccupied() ||
        occupiedWithoutReservation() ||
        !lanes.every((lane) => lane.canAdmit()) ||
        !owner.isOpen() ||
        reservation.revoked ||
        admission !== reservation ||
        closed
      )
        throw refused()
      group = g
      return { g, laneInputs }
    } finally {
      if (admission === reservation) admission = null
    }
  }

  async function start(input: ParallelDraftCodingStartInput, owner: Owner) {
    consume(input, owner)
    const { g, laneInputs } = reserve(input, owner)
    try {
      g.offClose = owner.onClose(() => revoke(g))
      if (!live(g) || soloOccupied()) throw refused()
      function begin(i: 0 | 1) {
        if (!live(g) || g.workers[i].cancelled) return Promise.reject(refused())
        return lanes[i].start(laneInputs[i], owner)
      }
      // Invoke before awaiting either. Each lane owns its own provider and raw transport.
      const results = await Promise.allSettled([begin(0), begin(1)])
      if (!live(g)) throw refused()
      function settle(i: 0 | 1): ParallelDraftCodingWorkerResult {
        const w = g.workers[i]
        const result = results[i]
        const actual = lanes[i].status(g.projectId, owner)
        if (
          w.cancelled ||
          result.status !== 'fulfilled' ||
          result.value.runId !== w.runId ||
          actual.kind !== 'active' ||
          actual.phase !== 'awaiting' ||
          !live(g)
        ) {
          w.phase = w.cancelled ? 'cancelled' : 'unavailable'
          return unavailable
        }
        w.phase = 'awaiting'
        return { kind: 'read_requested', usage: report(result.value.usage) }
      }
      const workers: [ParallelDraftCodingWorkerResult, ParallelDraftCodingWorkerResult] = [
        settle(0),
        settle(1),
      ]
      if (!live(g)) throw refused()
      return { groupId: g.groupId, workers }
    } catch {
      revoke(g)
      throw refused()
    } finally {
      for (const w of g.workers) w.pending = null
      g.pending -= 2
      prune()
    }
  }

  async function advance(groupId: string, slot: ParallelDraftCodingSlot, owner: Owner) {
    const g = find(groupId, owner)
    if (!g) throw refused()
    const i = slot === 'a' ? 0 : 1
    const w = g.workers[i]
    if (w.cancelled || w.pending !== null || w.phase !== 'awaiting') throw refused()
    const actual = lanes[i].status(g.projectId, owner)
    if (
      actual.kind !== 'active' ||
      actual.phase !== 'awaiting' ||
      !live(g) ||
      w.cancelled ||
      w.pending !== null ||
      w.phase !== 'awaiting'
    )
      throw refused()
    w.phase = 'propose'
    w.pending = 'advance'
    g.pending++
    try {
      const value = await lanes[i].advance(w.runId, owner)
      if (!live(g) || w.cancelled || value.runId !== w.runId) throw refused()
      const proposal = DraftCodingProposal.safeParse({
        oldText: value.oldText,
        newText: value.newText,
      })
      if (!proposal.success) throw refused()
      const usage = report(value.usage)
      if (!live(g) || w.cancelled) throw refused()
      w.phase = 'proposal_ready'
      return { groupId, slot, ...proposal.data, usage }
    } catch {
      if (live(g) && !w.cancelled) w.phase = 'unavailable'
      throw refused()
    } finally {
      w.pending = null
      g.pending--
      prune()
    }
  }

  function cancel(groupId: string, slot: ParallelDraftCodingSlot | 'all', owner: Owner) {
    const reserved = admission
    if (reserved?.owner === owner && reserved.groupId === groupId) {
      if (reserved.revoked || !owner.isOpen() || admission !== reserved || reserved.revoked)
        return { cancelled: false }
      reserved.revoked = true
      return { cancelled: true }
    }
    const g = find(groupId, owner)
    if (!g) return { cancelled: false }
    let cancelled = false
    for (const i of [0, 1] as const) {
      if (slot !== 'all' && slot !== (i === 0 ? 'a' : 'b')) continue
      const w = g.workers[i]
      if (w.cancelled || !['begin', 'awaiting', 'propose'].includes(w.phase)) continue
      w.cancelled = true
      w.phase = 'cancelled'
      // Pending local work is retired even if the lane has already completed its RPC.
      lanes[i].cancel(w.runId, owner)
      cancelled = true
    }
    prune()
    return { cancelled }
  }

  function status(projectId: string, owner: Owner): ParallelDraftCodingStatus {
    prune()
    if (!available() || !owner.isOpen() || !registered(projectId)) return unavailable
    const g = group
    if (!g || g.owner !== owner || g.projectId !== projectId || !live(g)) return { kind: 'none' }
    function phase(i: 0 | 1): ParallelDraftCodingWorkerPhase {
      const actual = lanes[i].status(projectId, owner)
      if (actual.kind === 'active') return actual.phase
      if (actual.kind === 'draining') return 'draining'
      const marker = g!.workers[i].phase
      return marker === 'proposal_ready' || marker === 'cancelled' ? marker : 'unavailable'
    }
    const workers: [ParallelDraftCodingWorkerPhase, ParallelDraftCodingWorkerPhase] = [
      phase(0),
      phase(1),
    ]
    if (!live(g)) return { kind: 'none' }
    return { kind: 'active', workers }
  }

  return {
    configured: available,
    occupied,
    start,
    advance,
    cancel,
    status,
    committed({ ops }: { ops: readonly CollectionOp[] }) {
      const changed = (projectId: string) =>
        ops.some(
          (op) =>
            op.collection === PROJECTS_COLLECTION &&
            (op.op === 'remove' ? op.id : op.entity.id) === projectId,
        )
      if (admission && changed(admission.projectId)) admission.revoked = true
      const g = group
      if (g && changed(g.projectId)) {
        // Hide status for replaced registrations before any notification.
        g.revoked = true
        detach(g)
      }
      for (const lane of lanes) lane.committed({ ops })
      prune()
    },
    close() {
      closed = true
      if (admission) admission.revoked = true
      if (group) {
        group.revoked = true
        detach(group)
      }
      for (const lane of lanes) lane.close()
      prune()
    },
  }
}
