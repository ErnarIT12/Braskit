import { cancelParallelDraftCoding } from '@braskit/contracts'
import { writableCodingConnection } from './draft-coding-common.ts'
import {
  pendingWorker,
  slots,
  type Card,
  type Grant,
  type Slot,
} from './parallel-draft-coding-model.ts'

export function sendCancel(grant: Grant, groupId: string, slot: Slot | 'all') {
  if (
    grant.client.connection.getState() !== grant.connection ||
    !writableCodingConnection(grant.connection)
  )
    return
  try {
    void grant.client.rpc.call(cancelParallelDraftCoding, { groupId, slot }).catch(() => {})
  } catch {
    // Best-effort cancellation of the original local connection, never retry or claim a refund.
  }
}
export function releasePair(card: Card | null) {
  if (!card) return
  card.grant.target.retire()
  card.grant.broker.retire()
  if (card.groupId && slots.some((slot) => pendingWorker(card.workers[slot])))
    sendCancel(card.grant, card.groupId, 'all')
}
