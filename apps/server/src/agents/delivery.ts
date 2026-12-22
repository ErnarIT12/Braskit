import { randomUUID } from 'node:crypto'
import {
  AGENT_ITEMS_COLLECTION,
  AGENT_SESSIONS_COLLECTION,
  AgentItem,
  AgentSession,
  AgentSessionId,
  MessageId,
  PROJECTS_COLLECTION,
  Project,
  TurnId,
  type Clock,
  reviewTurnFailure,
} from '@braskit/contracts'
import {
  AGENT_COMMANDS,
  AGENT_EFFECTS,
  type CoreStorage,
  type DeliverPayload,
  type EffectCommand,
  type EffectHandler,
  type EventCore,
  type Observation,
} from '@braskit/core'
import { resolveProjectPath } from '../projects/paths.ts'
import type { AgentProvider } from './provider.ts'
import type { AgentPreviews } from './preview.ts'
import type { ReviewTokenReport } from './review-token-report.ts'
import { measuredReviewReport, type ReviewUsage } from './review-usage.ts'

function delivery(raw: unknown): DeliverPayload {
  if (
    !raw ||
    typeof raw !== 'object' ||
    !('sessionId' in raw) ||
    !('messageId' in raw) ||
    !('turnId' in raw) ||
    !('delivery' in raw) ||
    raw.delivery !== 'turn'
  )
    throw new Error('Invalid agent delivery')
  return {
    sessionId: AgentSessionId.parse(raw.sessionId),
    messageId: MessageId.parse(raw.messageId),
    turnId: TurnId.parse(raw.turnId),
    delivery: 'turn',
  }
}

function observe(sessionId: string, observation: Observation): EffectCommand {
  return { type: AGENT_COMMANDS.observe, payload: { sessionId, observation } }
}

function end(turn: DeliverPayload, reason?: string) {
  return observe(turn.sessionId, {
    type: 'turn_completed',
    turnId: turn.turnId,
    outcome: reason ? 'failed' : 'success',
    durationMs: null,
    usage: null,
    totalCostUsd: null,
    error: reason ? { code: reviewTurnFailure.code, message: reason } : null,
  })
}

const interrupted = 'Agent interrupted. Send a new message to try again.'

// A restart must not spend a user's quota by launching forgotten pending turns.
// Previously running effects are instead written off by the worker's onAbandoned.
export function recoverPendingDeliveries(core: EventCore, storage: CoreStorage) {
  storage.transaction(() => {
    for (const row of storage.abandonPendingEffects('agent.')) {
      if (row.type !== AGENT_EFFECTS.deliver) continue
      const turn = delivery(row.payload)
      core.execute({
        ...end(turn, interrupted),
        actor: { kind: 'system', id: 'recovery' },
        id: 'abandoned:' + row.id,
      })
    }
  })
}

// The answer, acceptance and turn end settle together with the outbox row. No raw
// provider error ever enters the journal, outbox or logs, and no turn is auto-retried.
export function agentDelivery(
  core: EventCore,
  storage: CoreStorage,
  provider: AgentProvider | undefined,
  clock: Clock,
  previews: AgentPreviews,
  usage?: ReviewUsage,
): EffectHandler {
  return {
    maxAttempts: 1,
    onAbandoned: (raw) => [end(delivery(raw), interrupted)],
    onFailed: (raw) => [end(delivery(raw), 'Agent delivery failed.')],
    async run(raw, { cancel, effectId }) {
      const turn = delivery(raw)
      const { sessionId, messageId, turnId } = turn
      const sessionRow = storage.get(AGENT_SESSIONS_COLLECTION, sessionId)
      if (!sessionRow) return []
      const session = AgentSession.parse(sessionRow)
      if (session.activeTurnId !== turnId) return []
      const message = AgentItem.parse(storage.get(AGENT_ITEMS_COLLECTION, messageId))
      if (
        message.kind !== 'user_message' ||
        message.sessionId !== sessionId ||
        message.turnId !== turnId ||
        message.delivery !== 'sending' ||
        session.requested.permissionMode !== 'read-only' ||
        !provider ||
        provider.id !== session.provider
      )
        return [end(turn, 'Agent is unavailable.')]
      // Resolve the stored path again: a folder could have been replaced by a symlink.
      const folder = await resolveProjectPath(session.cwd)
      if (cancel.cancelled) return [end(turn, interrupted)]
      const project = Project.safeParse(storage.get(PROJECTS_COLLECTION, session.projectId))
      if (
        !folder.ok ||
        !project.success ||
        project.data.inspection.status !== 'ok' ||
        folder.pathKey !== project.data.pathKey ||
        session.cwd !== project.data.path
      )
        return [end(turn, 'Project folder is unavailable.')]
      const controller = new AbortController()
      cancel.onCancel(() => {
        usage?.cancel(sessionId, turnId)
        controller.abort()
        previews.clear(sessionId, turnId)
      })
      const started = core.execute({
        ...observe(sessionId, { type: 'turn_started', turnId }),
        actor: { kind: 'effect', id: String(effectId) },
        id: 'agent-start:' + effectId,
      })
      if (started.status !== 'accepted') return [end(turn, 'Failed to start agent.')]
      const itemId = randomUUID()
      let acceptingPreview = true
      let reportSeen = false
      let measured: ReviewTokenReport | undefined
      function onReviewTokenReport(report: ReviewTokenReport) {
        if (!acceptingPreview || cancel.cancelled) return
        // Ignore an ambiguous delivery rather than silently picking between two reports.
        try {
          measured = reportSeen ? undefined : measuredReviewReport(report)
        } catch {
          measured = undefined
        }
        reportSeen = true
      }
      function onTextDelta(text: string) {
        if (!acceptingPreview || cancel.cancelled) return
        const current = AgentSession.safeParse(storage.get(AGENT_SESSIONS_COLLECTION, sessionId))
        if (
          current.success &&
          current.data.activeTurnId === turnId &&
          !current.data.stopPending &&
          current.data.status !== 'interrupting'
        )
          previews.append(sessionId, turnId, itemId, text)
      }
      try {
        const text = await provider.run({
          sessionId,
          messageId,
          turnId,
          cwd: folder.path,
          text: message.text,
          signal: controller.signal,
          onTextDelta,
          ...(usage && provider.id === 'openai-review' ? { onReviewTokenReport } : {}),
        })
        if (cancel.cancelled) return [end(turn, interrupted)]
        if (!text.trim() || text.length > 200_000) {
          previews.clear(sessionId, turnId)
          return [end(turn, 'Invalid agent reply.')]
        }
        if (measured)
          usage?.stage(
            { projectId: session.projectId, sessionId, turnId, messageId, itemId, effectId },
            measured,
          )
        return [
          observe(sessionId, { type: 'accepted', messageIds: [messageId] }),
          observe(sessionId, {
            type: 'item',
            item: {
              id: itemId,
              sessionId,
              turnId,
              seq: 0, // The core assigns the next transcript position.
              createdAt: new Date(clock.now()).toISOString(),
              parentToolCallItemId: null,
              kind: 'assistant_text',
              text,
            },
          }),
          end(turn),
        ]
      } catch {
        previews.clear(sessionId, turnId)
        const reason = cancel.cancelled ? interrupted : reviewTurnFailure.message
        return [end(turn, reason)]
      } finally {
        acceptingPreview = false
      }
    },
  }
}
