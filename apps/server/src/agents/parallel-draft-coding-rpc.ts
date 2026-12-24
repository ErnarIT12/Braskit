import {
  advanceParallelDraftCoding,
  cancelParallelDraftCoding,
  getParallelDraftCodingAvailability,
  getParallelDraftCodingStatus,
  startParallelDraftCoding,
} from '@braskit/contracts'
import { method, RpcFailure, type CallContext } from '@braskit/rpc'
import type { createParallelDraftCodingRuns } from './parallel-draft-coding-runs.ts'

function owner(ctx: CallContext) {
  if (
    !ctx.session.scopes.includes('read') ||
    !ctx.session.scopes.includes('write') ||
    !ctx.connection.isOpen()
  )
    throw new RpcFailure('forbidden', 'Forbidden')
  return ctx.connection
}

export function parallelDraftCodingMethods(runs: ReturnType<typeof createParallelDraftCodingRuns>) {
  return [
    method(getParallelDraftCodingAvailability, () => ({ configured: runs.configured() })),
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
