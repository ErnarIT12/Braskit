import type { ClientSession } from '@braskit/client-core'
import { DraftCodingInstruction, type DraftCodingStageUsage } from '@braskit/contracts'
import { useRef, type RefObject } from 'react'
import type { HandoffTicket } from '../../review-handoff/model.ts'
import type {
  ReplacementOffer,
  createLocalReplacementBroker,
} from '../../review-handoff/replacement-broker.ts'
import type { OpenCodingConnection } from './draft-coding-common.ts'
import type { PrivateReplacementTarget } from './useReplacementTarget.tsx'

export type Slot = 'a' | 'b'
export const slots = ['a', 'b'] as const
export type WorkerPhase =
  | 'ready'
  | 'starting'
  | 'awaiting'
  | 'advancing'
  | 'proposal'
  | 'unavailable'
  | 'cancelled'
export type Worker = {
  phase: WorkerPhase
  instruction: string
  acknowledged: boolean
  firstUsage: DraftCodingStageUsage | null
  secondUsage: DraftCodingStageUsage | null
  candidate: string | null
}
export type Grant = {
  client: ClientSession
  connection: OpenCodingConnection
  projectId: string
  ticket: HandoffTicket
  target: PrivateReplacementTarget
  broker: ReturnType<typeof createLocalReplacementBroker>
}
export type Card = {
  grant: Grant
  phase: 'checking' | 'notConfigured' | 'ready' | 'running' | 'chosen'
  groupId: string | null
  workers: Record<Slot, Worker>
  chosen: Slot | null
  offer: ReplacementOffer | null
}
export type Notice = 'unavailable' | 'uncertain' | 'cancelled' | 'applied'
export type WorkerRefs = {
  instruction: RefObject<HTMLTextAreaElement | null>
  consent: RefObject<HTMLInputElement | null>
  advance: RefObject<HTMLButtonElement | null>
  cancel: RefObject<HTMLButtonElement | null>
  choose: RefObject<HTMLButtonElement | null>
}
export function useWorkerRefs(): WorkerRefs {
  return {
    instruction: useRef<HTMLTextAreaElement>(null),
    consent: useRef<HTMLInputElement>(null),
    advance: useRef<HTMLButtonElement>(null),
    cancel: useRef<HTMLButtonElement>(null),
    choose: useRef<HTMLButtonElement>(null),
  }
}
export function initialWorker(): Worker {
  return {
    phase: 'ready',
    instruction: '',
    acknowledged: false,
    firstUsage: null,
    secondUsage: null,
    candidate: null,
  }
}
export function pendingWorker(worker: Worker) {
  return worker.phase === 'starting' || worker.phase === 'awaiting' || worker.phase === 'advancing'
}
export function canChoose(card: Card, slot: Slot) {
  return (
    card.phase === 'running' &&
    card.chosen === null &&
    card.workers[slot].phase === 'proposal' &&
    card.workers[slot].candidate !== null &&
    !pendingWorker(card.workers[slot === 'a' ? 'b' : 'a']) &&
    card.workers[slot === 'a' ? 'b' : 'a'].phase !== 'ready'
  )
}
export function validTasks(card: Card) {
  return (
    card.workers.a.instruction.trim() !== card.workers.b.instruction.trim() &&
    slots.every((slot) => {
      const worker = card.workers[slot]
      return worker.acknowledged && DraftCodingInstruction.safeParse(worker.instruction).success
    })
  )
}
export function replaceWorker(card: Card, slot: Slot, worker: Worker): Card {
  return { ...card, workers: { ...card.workers, [slot]: worker } }
}
