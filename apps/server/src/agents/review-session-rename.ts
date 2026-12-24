import { randomUUID } from 'node:crypto'
import { renameReviewSession } from '@braskit/contracts'
import { AGENT_COMMANDS, type EventCore } from '@braskit/core'
import { method, RpcFailure } from '@braskit/rpc'
export function reviewSessionRenameMethod(core: EventCore, isCommitted: () => boolean) {
  return method(renameReviewSession, (input, ctx) => {
    const owner = ctx.connection
    if (
      !ctx.session.scopes.includes('read') ||
      !ctx.session.scopes.includes('write') ||
      !owner.isOpen() ||
      !isCommitted() ||
      !owner.isOpen() ||
      !isCommitted()
    )
      throw new RpcFailure('forbidden', 'Forbidden')
    // No caller-supplied command ID or old receipt lookup. The method is never replayed.
    const outcome = core.execute({
      id: randomUUID(),
      type: AGENT_COMMANDS.renameReview,
      payload: input,
      actor: { kind: 'user', id: ctx.session.id },
    })
    if (outcome.duplicate) throw new RpcFailure('internal', 'Rename could not be confirmed')
    if (outcome.status === 'rejected')
      throw new RpcFailure('rejected', outcome.message, { reason: outcome.code })
    if (outcome.position <= input.expectedTitleRevision)
      throw new RpcFailure('internal', 'Rename could not be confirmed')
    // The command emits one persisted rename event; this does not assert that it is still the latest title.
    return {
      projectId: input.projectId,
      sessionId: input.sessionId,
      title: input.title,
      position: outcome.position,
    }
  })
}
