import {
  DRAFT_CODING_PROVIDER_ID,
  DraftCodingRunRef,
  PROJECTS_COLLECTION,
  Project,
  type Clock,
  type CollectionOp,
  type ParallelDraftCodingProjectCapacity,
  type ParallelDraftCodingSlot,
  type ParallelDraftCodingStartInput,
  type ParallelDraftCodingStatus,
  type Timers,
} from '@braskit/contracts'
import type { ReadModel } from '@braskit/core'
import { RpcFailure, type RpcConnectionLifetime } from '@braskit/rpc'
import type { DraftCodingProvider } from './draft-coding-provider.ts'
import { createParallelDraftCodingRuns } from './parallel-draft-coding-runs.ts'
import type { CodingAdmissionHistory } from './coding-admission-history.ts'

type Owner = RpcConnectionLifetime
export type ParallelProviders = readonly [DraftCodingProvider, DraftCodingProvider]
type Engine = ReturnType<typeof createParallelDraftCodingRuns>
type Slot = { engine: Engine; binding: Binding | null }
type Binding = {
  owner: Owner
  projectId: string
  groupId: string
  pending: number
  revoked: boolean
  laneIds: Set<string>
  slot: Slot | null
}
const unavailable = { kind: 'unavailable' } as const
const none = { kind: 'none' } as const

function refused() {
  return new RpcFailure('rejected', 'Parallel Draft Coding request could not be completed.')
}

/** At most two fixed independent pair controllers. No retained task content or dynamic adapter. */
export function createParallelDraftCodingPool({
  first,
  second,
  solo,
  storage,
  clock,
  timers,
  isCommitted,
  soloOccupied,
  newId,
  history,
  changed = () => {},
}: {
  first: ParallelProviders | undefined
  second: ParallelProviders | undefined
  solo: DraftCodingProvider | undefined
  storage: Pick<ReadModel, 'get'>
  clock: Clock
  timers: Timers
  isCommitted(): boolean
  soloOccupied(): boolean
  newId(): string
  history: CodingAdmissionHistory
  changed?: () => void
}) {
  const slots: Slot[] = []
  const providers = new Set<DraftCodingProvider>(solo ? [solo] : [])
  let closed = false
  let transition: object | null = null
  let admission: Binding | null = null
  for (const pair of [first, second]) {
    // No second-only or partial/aliased expansion; first valid pair remains supported.
    if (!pair) break
    const [a, b] = pair
    let valid = false
    try {
      valid =
        pair.length === 2 &&
        !!a &&
        !!b &&
        a !== b &&
        [a, b].every(
          (p) =>
            !providers.has(p) &&
            p.id === DRAFT_CODING_PROVIDER_ID &&
            typeof p.transportAvailable === 'function',
        )
    } catch {
      /* configuration unavailable */
    }
    if (!valid) break
    providers.add(a)
    providers.add(b)
    const index = slots.length
    const engine = createParallelDraftCodingRuns({
      providers: [a, b],
      storage,
      clock,
      timers,
      isCommitted,
      soloOccupied,
      newId: () => laneId(index),
    })
    slots.push({ engine, binding: null })
  }
  function available() {
    return !closed && slots.length > 0
  }
  function capacity(): ParallelDraftCodingProjectCapacity {
    return available() ? { kind: 'configured', maxGroups: slots.length === 2 ? 2 : 1 } : unavailable
  }
  function registered(projectId: string) {
    try {
      if (!isCommitted()) return false
      const p = Project.safeParse(storage.get(PROJECTS_COLLECTION, projectId))
      return (
        p.success && p.data.id === projectId && p.data.inspection.status === 'ok' && isCommitted()
      )
    } catch {
      return false
    }
  }
  function exact(b: Binding) {
    return !closed && !b.revoked && b.slot !== null && b.slot.binding === b
  }
  function live(b: Binding) {
    try {
      return exact(b) && b.owner.isOpen() && registered(b.projectId) && b.owner.isOpen() && exact(b)
    } catch {
      return false
    }
  }
  function enter() {
    if (transition) return null
    const token = {}
    transition = token
    return token
  }
  function leave(token: object) {
    if (transition === token) transition = null
  }
  function occupiedSlot(slot: Slot) {
    try {
      return slot.engine.occupied()
    } catch {
      return true
    }
  }
  function sweepHeld(token: object) {
    for (const slot of slots) {
      const b = slot.binding
      if (
        b &&
        b.pending === 0 &&
        !occupiedSlot(slot) &&
        transition === token &&
        slot.binding === b &&
        b.pending === 0
      )
        slot.binding = null
    }
  }
  function sweep() {
    const token = enter()
    if (!token) return
    try {
      sweepHeld(token)
    } finally {
      leave(token)
    }
  }
  function occupied() {
    if (closed || transition) return true
    const token = enter()
    if (!token) return true
    try {
      sweepHeld(token)
      return (
        closed ||
        slots.some((slot) => slot.binding !== null || occupiedSlot(slot)) ||
        closed ||
        transition !== token
      )
    } finally {
      leave(token)
    }
  }
  function reserved(b: Binding, token: object) {
    return !closed && !b.revoked && admission === b && transition === token
  }
  function conflict(b: Binding) {
    return slots.some(
      ({ binding }) =>
        binding !== null &&
        binding !== b &&
        (binding.projectId === b.projectId || binding.groupId === b.groupId),
    )
  }
  function laneId(index: number) {
    const slot = slots[index],
      b = slot?.binding,
      token = transition
    if (!slot || !b || !token || !reserved(b, token) || b.slot !== slot || b.laneIds.size >= 2)
      throw refused()
    const id = newId()
    if (
      !DraftCodingRunRef.shape.runId.safeParse(id).success ||
      !reserved(b, token) ||
      slot.binding !== b ||
      b.laneIds.size >= 2 ||
      slots.some(({ binding }) => binding?.laneIds.has(id))
    )
      throw refused()
    b.laneIds.add(id)
    return id
  }
  async function start(input: ParallelDraftCodingStartInput, owner: Owner) {
    if (!history.consume(owner, input.sequence, input.groupId)) throw refused()
    const token = enter()
    if (!token) throw refused()
    const b: Binding = {
      owner,
      projectId: input.projectId,
      groupId: input.groupId,
      pending: 1,
      revoked: false,
      laneIds: new Set(),
      slot: null,
    }
    admission = b
    let work: ReturnType<Engine['start']> | undefined
    try {
      changed()
      if (!available() || !owner.isOpen() || !registered(b.projectId) || !reserved(b, token))
        throw refused()
      sweepHeld(token)
      if (conflict(b) || !reserved(b, token) || soloOccupied()) throw refused()
      const slot = slots.find((s) => s.binding === null && !occupiedSlot(s) && s.binding === null)
      if (
        !slot ||
        !reserved(b, token) ||
        slot.binding ||
        conflict(b) ||
        !owner.isOpen() ||
        !registered(b.projectId) ||
        soloOccupied() ||
        occupiedSlot(slot) ||
        !owner.isOpen() ||
        !reserved(b, token) ||
        slot.binding ||
        conflict(b)
      )
        throw refused()
      b.slot = slot
      slot.binding = b
      // The inner async method executes synchronous admission while transition is held.
      work = slot.engine.start(input, owner)
    } catch {
      b.revoked = true
      throw refused()
    } finally {
      if (admission === b) admission = null
      leave(token)
      if (!work) {
        b.pending--
        sweep()
      }
    }
    try {
      if (!work) throw refused()
      const result = await work
      if (!live(b) || result.groupId !== b.groupId || !exact(b)) throw refused()
      return result
    } catch {
      throw refused()
    } finally {
      b.pending--
      sweep()
    }
  }
  function find(groupId: string, owner: Owner) {
    const b = slots.find(
      (s) => s.binding?.owner === owner && s.binding.groupId === groupId,
    )?.binding
    return b && live(b) ? b : null
  }
  async function advance(groupId: string, slot: ParallelDraftCodingSlot, owner: Owner) {
    changed()
    const b = find(groupId, owner)
    if (!b || !b.slot || !exact(b)) throw refused()
    b.pending++
    try {
      const result = await b.slot.engine.advance(groupId, slot, owner)
      if (!live(b) || result.groupId !== groupId || result.slot !== slot || !exact(b))
        throw refused()
      return result
    } catch {
      throw refused()
    } finally {
      b.pending--
      sweep()
    }
  }
  function cancel(groupId: string, slot: ParallelDraftCodingSlot | 'all', owner: Owner) {
    changed()
    const a = admission
    if (a?.owner === owner && a.groupId === groupId && !a.slot) {
      if (a.revoked || !owner.isOpen() || admission !== a || a.slot || a.revoked)
        return { cancelled: false }
      a.revoked = true
      return { cancelled: true }
    }
    const b = find(groupId, owner)
    if (!b || !b.slot || !exact(b)) return { cancelled: false }
    b.pending++
    try {
      return b.slot.engine.cancel(groupId, slot, owner)
    } finally {
      b.pending--
      sweep()
    }
  }
  function status(projectId: string, owner: Owner): ParallelDraftCodingStatus {
    try {
      if (
        !available() ||
        !owner.isOpen() ||
        !registered(projectId) ||
        !owner.isOpen() ||
        !available()
      )
        return unavailable
      const b = slots.find(
        (s) => s.binding?.owner === owner && s.binding.projectId === projectId,
      )?.binding
      if (!b || !b.slot || !live(b)) return none
      const result = b.slot.engine.status(projectId, owner)
      return live(b) && exact(b) ? result : none
    } catch {
      return unavailable
    }
  }
  return {
    configured: available,
    capacity,
    groupLimit: (): 1 | 2 => (slots.length === 2 ? 2 : 1),
    occupied,
    start,
    advance,
    cancel,
    status,
    committed({ ops }: { ops: readonly CollectionOp[] }) {
      const touched = (id: string) =>
        ops.some(
          (op) =>
            op.collection === PROJECTS_COLLECTION &&
            (op.op === 'remove' ? op.id : op.entity.id) === id,
        )
      if (admission && touched(admission.projectId)) admission.revoked = true
      for (const { binding } of slots)
        if (binding && touched(binding.projectId)) binding.revoked = true
      if (ops.some((op) => op.collection === PROJECTS_COLLECTION)) changed()
      for (const { engine } of slots) engine.committed({ ops })
      sweep()
    },
    close() {
      closed = true
      changed()
      if (admission) admission.revoked = true
      for (const { binding } of slots) if (binding) binding.revoked = true
      for (const { engine } of slots) engine.close()
      sweep()
    },
  }
}
