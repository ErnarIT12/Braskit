import {
  advanceDraftCoding,
  cancelDraftCoding,
  getDraftCodingAvailability,
  getDraftCodingStatus,
  getDraftCodingUsageSupport,
  startDraftCoding,
} from '@braskit/contracts'
import { method, RpcFailure, type CallContext } from '@braskit/rpc'
import type { createDraftCodingRuns } from './draft-coding-runs.ts'

function owner(ctx: CallContext) {
  if (
    !ctx.session.scopes.includes('read') ||
    !ctx.session.scopes.includes('write') ||
    !ctx.connection.isOpen()
  )
    throw new RpcFailure('forbidden', 'Forbidden')
  return ctx.connection
}

export function draftCodingMethods(runs: ReturnType<typeof createDraftCodingRuns>) {
  return [
    method(getDraftCodingAvailability, () => ({ configured: runs.configured() })),
    method(getDraftCodingUsageSupport, () => ({ supported: true as const })),
    method(getDraftCodingStatus, ({ projectId }, ctx) => runs.status(projectId, owner(ctx))),
    method(startDraftCoding, (input, ctx) => runs.start(input, owner(ctx))),
    method(advanceDraftCoding, ({ runId }, ctx) => runs.advance(runId, owner(ctx))),
    method(cancelDraftCoding, ({ runId }, ctx) => runs.cancel(runId, owner(ctx))),
  ]
}
