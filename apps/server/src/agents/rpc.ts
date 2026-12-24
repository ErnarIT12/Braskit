import {
  AGENT_ITEMS_COLLECTION,
  AGENT_SESSIONS_COLLECTION,
  AgentItem,
  AgentSession,
  PROJECTS_COLLECTION,
  Project,
  agentSessionsTopic,
  agentTranscriptTopic,
  createAgentSession,
  getReviewAvailability,
  listAgentHistory,
  getReviewTokenUsage,
  getProjectReviewTokenUsage,
  isRetryableReviewFailure,
  retryAgentTurn,
  sendAgentMessage,
  type MessageDelivery,
  type ReviewTokenUsage,
  type ProjectReviewTokenUsage,
} from '@braskit/contracts'
import {
  AGENT_COMMANDS,
  type CommandOutcome,
  type CoreStorage,
  type CreateSessionPayload,
  type EventCore,
} from '@braskit/core'
import {
  RpcFailure,
  collectionQueryTopic,
  collectionTopic,
  method,
  type MethodHandler,
  type TopicHandler,
} from '@braskit/rpc'
import { readOnlyCapabilities, type AgentProvider } from './provider.ts'
import type { ReviewUsage } from './review-usage.ts'

const reject = (reason: string, message: string) => new RpcFailure('rejected', message, { reason })
const unavailable = () => reject('provider_unknown', 'Agent provider is unavailable')

function ack<T>(outcome: CommandOutcome) {
  if (outcome.status === 'rejected') throw reject(outcome.code, outcome.message)
  // method() validates the persisted receipt against the command's result schema.
  return { position: outcome.position, ...(outcome.result as T) }
}

function history(storage: CoreStorage, sessionId: string, limit: number, before?: number) {
  const page = {
    orderBy: 'seq',
    direction: 'desc' as const,
    limit: limit + 1,
    ...(before === undefined ? {} : { after: before }),
  }
  const rows = storage.listWhere(AGENT_ITEMS_COLLECTION, { sessionId }, page)
  const items = rows
    .slice(0, limit)
    .reverse()
    .map((row) => AgentItem.parse(row))
  return { items, hasMore: rows.length > limit }
}

export function agentMethods(
  core: EventCore,
  storage: CoreStorage,
  provider: AgentProvider | undefined,
): MethodHandler[] {
  return [
    method(getReviewAvailability, () => ({ configured: provider?.id === 'openai-review' })),
    method(createAgentSession, ({ commandId, input }, { session }) => {
      const type = AGENT_COMMANDS.create
      const previous = core.findOutcome(commandId, type)
      if (previous) return ack<{ sessionId: string }>(previous)
      if (!provider || provider.id !== input.provider) throw unavailable()
      if (
        input.model != null ||
        input.effort != null ||
        (input.permissionMode !== undefined && input.permissionMode !== 'read-only')
      )
        throw reject('mode_unsupported', 'Only the default read-only mode is available')
      const project = Project.safeParse(storage.get(PROJECTS_COLLECTION, input.projectId))
      if (!project.success) throw reject('project_not_found', 'Project not found')
      if (project.data.inspection.status !== 'ok')
        throw reject('project_not_found', 'Project folder is not ready')
      if (provider.id === 'codex' && !project.data.inspection.isGitRepo)
        throw reject('project_not_found', 'Choose a Git repository for Codex')
      const payload: CreateSessionPayload = {
        projectId: input.projectId,
        provider: provider.id,
        title: input.title ?? null,
        capabilities: readOnlyCapabilities,
        permissionMode: 'read-only',
        model: null,
        effort: null,
      }
      const actor = { kind: 'user' as const, id: session.id }
      return ack<{ sessionId: string }>(core.execute({ id: commandId, type, payload, actor }))
    }),
    method(sendAgentMessage, ({ commandId, input }, { session }) => {
      type Sent = { messageId: string; delivery: MessageDelivery }
      const type = AGENT_COMMANDS.send
      const previous = core.findOutcome(commandId, type)
      if (previous) return ack<Sent>(previous)
      const row = storage.get(AGENT_SESSIONS_COLLECTION, input.sessionId)
      if (!row) throw reject('session_not_found', 'Session not found')
      const agent = AgentSession.parse(row)
      if (!provider || provider.id !== agent.provider) throw unavailable()
      if (!storage.get(PROJECTS_COLLECTION, agent.projectId))
        throw reject('project_not_found', 'Project not found')
      if (input.mode !== 'turn' || agent.requested.permissionMode !== 'read-only')
        throw reject('mode_unsupported', 'Only individual read-only turns are available')
      if (agent.activeTurnId) throw reject('session_busy', 'A turn is running')
      if (!input.text.trim()) throw new RpcFailure('bad_request', 'Enter a message')
      const actor = { kind: 'user' as const, id: session.id }
      return ack<Sent>(core.execute({ id: commandId, type, payload: input, actor }))
    }),
    method(retryAgentTurn, ({ commandId, input }, { session }) => {
      type Retried = { messageId: string }
      const type = AGENT_COMMANDS.retry
      const previous = core.findOutcome(commandId, type)
      if (previous) return ack<Retried>(previous)
      const row = storage.get(AGENT_SESSIONS_COLLECTION, input.sessionId)
      if (!row) throw reject('session_not_found', 'Session not found')
      const agent = AgentSession.parse(row)
      if (provider?.id !== 'openai-review' || agent.provider !== provider.id) throw unavailable()
      if (
        agent.requested.permissionMode !== 'read-only' ||
        agent.requested.model !== null ||
        agent.requested.effort !== null
      )
        throw reject('mode_unsupported', 'Only the default read-only mode is available')
      if (
        agent.status !== 'idle' ||
        agent.activeTurnId ||
        agent.stopPending ||
        agent.queue.count > 0
      )
        throw reject('session_busy', 'Another task is active or queued')
      const project = Project.safeParse(storage.get(PROJECTS_COLLECTION, agent.projectId))
      if (!project.success || project.data.inspection.status !== 'ok')
        throw reject('project_not_found', 'Project folder is not ready')

      const page = { orderBy: 'seq', direction: 'desc' as const, limit: 1 }
      const [latest] = storage.listWhere(
        AGENT_ITEMS_COLLECTION,
        { sessionId: input.sessionId, kind: 'turn_end' },
        page,
      )
      const failed = latest && AgentItem.parse(latest)
      if (!failed || failed.turnId !== input.turnId || !isRetryableReviewFailure(failed))
        throw reject('turn_not_retryable', 'Only the latest failed review can be retried')
      const actor = { kind: 'user' as const, id: session.id }
      return ack<Retried>(core.execute({ id: commandId, type, payload: input, actor }))
    }),
    method(listAgentHistory, ({ sessionId, limit, beforeSeq }) => {
      return history(storage, sessionId, limit, beforeSeq)
    }),
  ]
}

export function reviewUsageMethod(usage: Pick<ReviewUsage, 'read'>): MethodHandler {
  return method(getReviewTokenUsage, (scope): ReviewTokenUsage => {
    const value = usage.read(scope)
    return value
      ? {
          kind: 'reported',
          inputTokens: value.report.inputTokens,
          outputTokens: value.report.outputTokens,
          validForMs: value.validForMs,
        }
      : { kind: 'unavailable' }
  })
}

export function projectReviewUsageMethod(usage: Pick<ReviewUsage, 'readProject'>): MethodHandler {
  return method(getProjectReviewTokenUsage, ({ projectId }): ProjectReviewTokenUsage => {
    const value = usage.readProject(projectId)
    return value ? { kind: 'reported', ...value } : { kind: 'unavailable' }
  })
}

export function agentTopics(storage: CoreStorage): TopicHandler[] {
  return [
    collectionTopic(agentSessionsTopic, {
      list: () => storage.list(AGENT_SESSIONS_COLLECTION).map((row) => AgentSession.parse(row)),
    }),
    collectionQueryTopic(agentTranscriptTopic, {
      page: ({ sessionId }) => history(storage, sessionId, 100),
    }),
  ]
}
