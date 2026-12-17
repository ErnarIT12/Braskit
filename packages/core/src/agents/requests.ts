import { AGENT_ITEMS_COLLECTION, AgentEvents, AgentItem } from '@braskit/contracts'
import { command, type CommandSpec, type ReadModel } from '../types.ts'
import {
  AGENT_COMMANDS,
  AGENT_EFFECTS,
  agentEffect,
  agentEvent,
  offersMode,
  reject,
  withSession,
} from './sessions.ts'

export function findRequest(read: ReadModel, sessionId: string, requestId: string) {
  const item = read.listWhere(AGENT_ITEMS_COLLECTION, { sessionId, requestId })[0]
  const parsed = item && AgentItem.parse(item)
  return parsed?.kind === 'request' ? parsed : null
}

export function expireRequests(read: ReadModel, sessionId: string, turnId: string) {
  return read.listWhere(AGENT_ITEMS_COLLECTION, { sessionId, turnId }).flatMap((row) => {
    const item = AgentItem.parse(row)
    if (item.kind !== 'request' || (item.status !== 'pending' && item.status !== 'answered'))
      return []
    const { requestId } = item
    return [agentEvent('agent.request_closed', { sessionId, requestId, status: 'expired' })]
  })
}

export const requestCommands: Record<string, CommandSpec> = {
  [AGENT_COMMANDS.answer]: command(
    AgentEvents['agent.request_answered'].data,
    ({ sessionId, requestId, response }, { read }) =>
      withSession(read, sessionId, (session) => {
        const request = findRequest(read, sessionId, requestId)
        if (
          !request ||
          request.status !== 'pending' ||
          request.turnId !== session.activeTurnId ||
          session.status === 'interrupting'
        )
          return reject('request_not_pending', 'Request is not pending')
        const { body } = request
        if (response.type !== body.type)
          return reject('response_mismatch', 'Response does not match this request')
        if (
          body.type === 'approval' &&
          response.type === 'approval' &&
          response.decision === 'allow_session' &&
          !body.canAllowForSession
        )
          return reject('mode_unsupported', 'This request does not allow session-wide approval')
        if (
          body.type === 'plan' &&
          response.type === 'plan' &&
          response.nextPermissionMode !== null &&
          (!body.suggestedModes.includes(response.nextPermissionMode) ||
            !offersMode(session.capabilities, response.nextPermissionMode))
        )
          return reject('mode_unsupported', 'This permission mode was not offered')
        const payload = { sessionId, requestId, response }
        return {
          kind: 'accept',
          events: [agentEvent('agent.request_answered', payload)],
          effects: [agentEffect(AGENT_EFFECTS.answer, payload)],
        }
      }),
  ),
}
