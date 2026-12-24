import {
  AGENT_SESSIONS_COLLECTION,
  AgentEvents,
  AgentSession,
  AgentSessionId,
  PROJECTS_COLLECTION,
  Project,
  RenameReviewSessionInput,
  reviewSessionRenamable,
  type AgentRejection,
} from '@braskit/contracts'
import { z } from 'zod'
import { command, type CommandSpec, type Decision, type ReadModel } from '../types.ts'

export const AGENT_COMMANDS = {
  create: 'agent.session.create',
  rename: 'agent.session.rename',
  renameReview: 'agent.reviewSession.rename',
  remove: 'agent.session.delete',
  stop: 'agent.session.stop',
  configure: 'agent.session.configure',
  send: 'agent.message.send',
  cancel: 'agent.message.cancel',
  interrupt: 'agent.turn.interrupt',
  retry: 'agent.turn.retry',
  resumeQueue: 'agent.queue.resume',
  answer: 'agent.request.answer',
  // Issued by the server itself, never by a person.
  observe: 'agent.observe',
  recover: 'agent.recover',
} as const
export const AGENT_EFFECTS = {
  deliver: 'agent.deliver',
  interrupt: 'agent.interrupt',
  answer: 'agent.answer',
  configure: 'agent.configure',
  stop: 'agent.stop',
} as const

export type StopPayload = { sessionId: string; stopId?: string }
// Only what the command asked to change: a field that is absent keeps what the provider has.
export type ConfigurePayload = z.infer<typeof configurePayload>

const created = AgentEvents['agent.session_created'].data
const requested = AgentSession.shape.requested.shape
const createPayload = z.strictObject({
  projectId: created.shape.projectId,
  provider: created.shape.provider,
  capabilities: created.shape.capabilities,
  title: created.shape.title,
  ...requested,
})
// What the server sends: the client input with the capabilities of the provider filled in.
export type CreateSessionPayload = z.infer<typeof createPayload>
const sessionPayload = AgentEvents['agent.session_deleted'].data
const configurePayload = z.strictObject({
  sessionId: AgentSessionId,
  model: requested.model.optional(),
  effort: requested.effort.optional(),
  permissionMode: requested.permissionMode.optional(),
})

export function agentEvent<K extends keyof typeof AgentEvents>(
  type: K,
  data: z.input<(typeof AgentEvents)[K]['data']> & { sessionId: string },
) {
  return { stream: 'agent:' + data.sessionId, type, data }
}
// All effects of a session share one lane, so they reach the provider in order.
export function agentEffect(type: string, payload: { sessionId: string }) {
  return { type, lane: 'agent:' + payload.sessionId, payload }
}
export function reject(code: AgentRejection, message: string): Decision {
  return { kind: 'reject', code, message }
}
export function findSession(read: ReadModel, sessionId: string): AgentSession | null {
  const row = read.get(AGENT_SESSIONS_COLLECTION, sessionId)
  return row && AgentSession.parse(row)
}
export function withSession(
  read: ReadModel,
  sessionId: string,
  decide: (session: AgentSession) => Decision,
): Decision {
  const session = findSession(read, sessionId)
  return session ? decide(session) : reject('session_not_found', 'Session not found')
}
export function offersMode(capabilities: AgentSession['capabilities'], mode: string): boolean {
  return capabilities.permissionModes.some((offered) => offered.id === mode)
}
const unsupported = () => reject('mode_unsupported', 'The provider does not support this setting')

export const sessionCommands: Record<string, CommandSpec> = {
  [AGENT_COMMANDS.create]: command(createPayload, (input, ctx) => {
    const project = ctx.read.get(PROJECTS_COLLECTION, input.projectId)
    if (!project) return reject('project_not_found', 'Project not found')
    if (!offersMode(input.capabilities, input.permissionMode)) return unsupported()
    const sessionId = ctx.newId()
    const { projectId, provider, capabilities, title, model, effort, permissionMode } = input
    return {
      kind: 'accept',
      events: [
        agentEvent('agent.session_created', {
          sessionId,
          projectId,
          provider,
          capabilities,
          cwd: Project.parse(project).path,
          title,
          requested: { model, effort, permissionMode },
        }),
      ],
      result: { sessionId },
    }
  }),
  [AGENT_COMMANDS.rename]: command(AgentEvents['agent.session_renamed'].data, (input, { read }) =>
    withSession(read, input.sessionId, (session) => ({
      kind: 'accept',
      events: session.title === input.title ? [] : [agentEvent('agent.session_renamed', input)],
    })),
  ),
  [AGENT_COMMANDS.renameReview]: command(RenameReviewSessionInput, (input, { read, actor }) => {
    const project = Project.safeParse(read.get(PROJECTS_COLLECTION, input.projectId))
    if (
      !project.success ||
      project.data.id !== input.projectId ||
      project.data.inspection.status !== 'ok'
    )
      return reject('project_not_found', 'Project not found or not ready')
    const parsed = AgentSession.safeParse(read.get(AGENT_SESSIONS_COLLECTION, input.sessionId))
    if (
      !parsed.success ||
      parsed.data.id !== input.sessionId ||
      parsed.data.projectId !== input.projectId ||
      parsed.data.provider !== 'openai-review'
    )
      return reject('session_not_found', 'Review session not found')
    const s = parsed.data
    if (actor.kind !== 'user' || !reviewSessionRenamable(s))
      return reject('session_busy', 'Review session is not available for renaming')
    if (s.title !== input.expectedTitle || (s.titleRevision ?? 0) !== input.expectedTitleRevision)
      return reject('title_conflict', 'Session name changed')
    if (s.title === input.title) return reject('title_unchanged', 'Session name is unchanged')
    return {
      kind: 'accept',
      events: [agentEvent('agent.session_renamed', { sessionId: s.id, title: input.title })],
    }
  }),
  [AGENT_COMMANDS.remove]: command(sessionPayload, (input, { read }) =>
    withSession(read, input.sessionId, () => ({
      kind: 'accept',
      events: [agentEvent('agent.session_deleted', input)],
      effects: [agentEffect(AGENT_EFFECTS.stop, input)],
    })),
  ),
  [AGENT_COMMANDS.stop]: command(sessionPayload, (input, { read, newId }) =>
    withSession(read, input.sessionId, (session) => {
      if (session.stopPending) return { kind: 'accept', events: [] }
      const payload = { ...input, stopId: newId() }
      return {
        kind: 'accept',
        events: [agentEvent('agent.stop_requested', payload)],
        effects: [agentEffect(AGENT_EFFECTS.stop, payload)],
      }
    }),
  ),
  [AGENT_COMMANDS.configure]: command(configurePayload, (input, { read }) =>
    withSession(read, input.sessionId, (session) => {
      if (session.activeTurnId) return reject('session_busy', 'A turn is running')
      const { capabilities } = session
      const { model, effort, permissionMode } = input
      if (
        (model !== undefined && !capabilities.modelSwitch) ||
        (effort !== undefined && !capabilities.effortSwitch) ||
        (permissionMode !== undefined && !offersMode(capabilities, permissionMode))
      )
        return unsupported()
      if (model === undefined && effort === undefined && permissionMode === undefined)
        return { kind: 'accept', events: [] }
      return {
        kind: 'accept',
        events: [
          agentEvent('agent.session_configured', {
            sessionId: input.sessionId,
            requested: {
              model: model === undefined ? session.requested.model : model,
              effort: effort === undefined ? session.requested.effort : effort,
              permissionMode: permissionMode ?? session.requested.permissionMode,
            },
          }),
        ],
        effects: [agentEffect(AGENT_EFFECTS.configure, input)],
      }
    }),
  ),
}
