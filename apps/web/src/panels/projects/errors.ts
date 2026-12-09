import { RpcCallError } from '@braskit/client-core'
import { ProjectRejection } from '@braskit/contracts'

export type ProjectErrorKey = `projects.errors.${ProjectRejection | 'unknown'}`

/**
 * The key of the message that explains why a project command failed. The server names the
 * reason of a rejection; anything else, such as a reason from a newer server, gets the general
 * message.
 */
export function projectErrorKey(error: unknown): ProjectErrorKey {
  if (error instanceof RpcCallError && error.code === 'rejected') {
    const data: unknown = error.data
    const reason = ProjectRejection.safeParse(
      typeof data === 'object' && data !== null && 'reason' in data ? data.reason : undefined,
    )
    if (reason.success) return `projects.errors.${reason.data}`
  }
  return 'projects.errors.unknown'
}
