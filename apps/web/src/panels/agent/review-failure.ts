import { RpcCallError } from '@braskit/client-core'

type FailureReason =
  | 'uncertain'
  | 'unavailable'
  | 'busy'
  | 'failed'
  | 'folder'
  | 'missing'
  | 'notRetryable'
export type Failure = `panel.agent.${FailureReason}`

export function failureKey(error: unknown): Failure {
  if (error instanceof RpcCallError) {
    const { data, code } = error
    if (code === 'timeout') return 'panel.agent.uncertain'
    if (code === 'unknown_method') return 'panel.agent.unavailable'
    if (code === 'rejected' && data && typeof data === 'object' && 'reason' in data) {
      if (data.reason === 'provider_unknown') return 'panel.agent.unavailable'
      if (data.reason === 'project_not_found') return 'panel.agent.folder'
      if (data.reason === 'session_not_found') return 'panel.agent.missing'
      if (data.reason === 'session_busy') return 'panel.agent.busy'
      if (data.reason === 'turn_not_retryable') return 'panel.agent.notRetryable'
    }
  }
  return 'panel.agent.failed'
}
