import { useEffect, useMemo, useState } from 'react'
import { resolveServerUrl } from './server-url.ts'
import { openConnection, type ConnectionState } from './connection.ts'
const labels = {
  connecting: 'Connecting…',
  connected: 'Connected',
  incompatible: 'Incompatible server',
  failed: 'Connection failed',
  closed: 'Disconnected',
}
export function App() {
  const endpoint = useMemo(
    () =>
      resolveServerUrl({
        search: window.location.search,
        envUrl: import.meta.env.VITE_BRASKIT_SERVER_URL,
      }),
    [],
  )
  const [state, setState] = useState<ConnectionState>(() =>
    endpoint.ok ? { status: 'connecting' } : { status: 'failed', message: endpoint.error },
  )
  useEffect(() => {
    if (endpoint.ok) return openConnection(endpoint.url, setState)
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
          {(state.status === 'incompatible' || state.status === 'failed') && (
            <p data-testid="connection-detail">{state.message}</p>
          )}
        </div>
      </section>
    </main>
  )
}
