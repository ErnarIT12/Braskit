import type { BraskitBridge } from '@braskit/contracts'
import { useEffect, useMemo, useState } from 'react'
import { resolveEndpoint } from './server-url.ts'
import { openConnection, type ConnectionState } from './connection.ts'
declare global {
  interface Window {
    // Present only in the desktop app, where its preload script defines it.
    braskit?: BraskitBridge
  }
}
const labels = {
  connecting: 'Connecting…',
  connected: 'Connected',
  incompatible: 'Incompatible server',
  unauthorized: 'Unauthorized',
  failed: 'Connection failed',
  closed: 'Disconnected',
}
function readEndpoint() {
  const { pathname, search, hash } = window.location
  const endpoint = resolveEndpoint({
    search,
    hash,
    envUrl: import.meta.env.VITE_BRASKIT_SERVER_URL,
    storage: window.sessionStorage,
    bridge: window.braskit,
  })
  // The token must not stay in the address bar or the history.
  if (new URLSearchParams(hash.slice(1)).has('token'))
    window.history.replaceState(window.history.state, '', pathname + search)
  return endpoint
}
export function App() {
  const endpoint = useMemo(readEndpoint, [])
  const [state, setState] = useState<ConnectionState>({ status: 'connecting' })
  useEffect(() => {
    let mounted = true
    let close: (() => void) | undefined
    void endpoint.then((resolved) => {
      if (!mounted) return
      if (resolved.ok) close = openConnection(resolved, setState)
      else setState({ status: 'failed', message: resolved.error })
    })
    return () => {
      mounted = false
      close?.()
    }
  }, [endpoint])
  return (
    <main>
      <section data-state={state.status}>
        <h1>Braskit</h1>
        <div role="status" aria-live="polite" aria-atomic="true">
          <h2 data-testid="connection-status">{labels[state.status]}</h2>
          {state.status === 'connected' && (
            <p data-testid="server-info">
              {state.server.name} {state.server.version} · protocol {state.protocol}
            </p>
          )}
          {'message' in state && <p data-testid="connection-detail">{state.message}</p>}
        </div>
      </section>
    </main>
  )
}
