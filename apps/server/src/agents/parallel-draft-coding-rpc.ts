import {
  advanceParallelDraftCoding,
  cancelParallelDraftCoding,
  getParallelDraftCodingAvailability,
  getParallelDraftCodingProjectCapacity,
  getParallelDraftCodingStatus,
  startParallelDraftCoding,
} from '@braskit/contracts'
import { method, RpcFailure, type CallContext } from '@braskit/rpc'
import type { createParallelDraftCodingPool } from './parallel-draft-coding-pool.ts'

function owner(ctx: CallContext) {
  if (
    !ctx.session.scopes.includes('read') ||
    !ctx.session.scopes.includes('write') ||
    !ctx.connection.isOpen()
  )
    throw new RpcFailure('forbidden', 'Forbidden')
  return ctx.connection
}

export function parallelDraftCodingMethods(runs: ReturnType<typeof createParallelDraftCodingPool>) {
  return [
    method(getParallelDraftCodingAvailability, () => ({ configured: runs.configured() })),
    method(getParallelDraftCodingProjectCapacity, (_input, ctx) => {
      try {
        if (
          !ctx.session.scopes.includes('read') ||
          !ctx.session.scopes.includes('write') ||
          !ctx.connection.isOpen()
        )
          return { kind: 'unavailable' as const }
        const cap = runs.capacity()
        return ctx.connection.isOpen() ? cap : { kind: 'unavailable' as const }
      } catch {
        return { kind: 'unavailable' as const }
      }
    }),
    method(startParallelDraftCoding, (input, ctx) => runs.start(input, owner(ctx))),
    method(advanceParallelDraftCoding, ({ groupId, slot }, ctx) =>
      runs.advance(groupId, slot, owner(ctx)),
    ),
    method(cancelParallelDraftCoding, ({ groupId, slot }, ctx) =>
      runs.cancel(groupId, slot, owner(ctx)),
    ),
    method(getParallelDraftCodingStatus, ({ projectId }, ctx) =>
      runs.status(projectId, owner(ctx)),
    ),
  ]
}
