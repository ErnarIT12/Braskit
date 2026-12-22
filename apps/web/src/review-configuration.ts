import type { ConnectionState } from '@braskit/client-core'

export type ReviewConfigurationResult = 'configured' | 'notConfigured' | 'unavailable'
export type ReviewConfiguration = ReviewConfigurationResult | 'checking'

function canRead(connection: ConnectionState): boolean {
  return connection.status === 'open' && connection.session.scopes.includes('read')
}

export function reviewConfigurationFor(
  connection: ConnectionState,
  result: ReviewConfigurationResult | undefined,
): ReviewConfiguration {
  return canRead(connection) ? (result ?? 'checking') : 'unavailable'
}

/** Checks the same open connection once. Old results cannot enable actions on a new link. */
export function observeReviewConfiguration(
  connection: ConnectionState,
  getConnection: () => ConnectionState,
  read: () => Promise<{ configured: boolean }>,
  report: (result: ReviewConfigurationResult) => void,
): () => void {
  let active = true
  const current = () => active && getConnection() === connection
  async function check() {
    if (!canRead(connection) || !current()) return
    try {
      const value = await read()
      if (!current()) return
      if (value.configured === true) report('configured')
      else if (value.configured === false) report('notConfigured')
      else report('unavailable')
    } catch {
      // An older server, a failed connection or an invalid reply is not a known configuration.
      if (current()) report('unavailable')
    }
  }
  // The connection publishes open before attaching RPC. Let that stack finish first.
  queueMicrotask(() => void check())
  return () => {
    active = false
  }
}
