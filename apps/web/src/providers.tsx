import type { ClientSession, ConnectionState } from '@braskit/client-core'
import type { BraskitBridge } from '@braskit/contracts'
import type { i18n } from '@braskit/i18n'
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  type ReactElement,
  type ReactNode,
} from 'react'
import { I18nextProvider } from 'react-i18next'
import { useStore } from 'zustand'
import { createStore, type StoreApi } from 'zustand/vanilla'

/** What the server panel shows beyond the current state: how often and why the link broke. */
export type ConnectionDiagnostics = { reconnects: number; lastReason: string | null }

type Context = {
  session: ClientSession
  bridge: BraskitBridge | undefined
  diagnostics: StoreApi<ConnectionDiagnostics>
}
/** The session starts before the first render, so the first retries may already have happened. */
function diagnosticsOf(state: ConnectionState): ConnectionDiagnostics {
  return state.status === 'reconnecting'
    ? { reconnects: state.attempt, lastReason: state.reason }
    : { reconnects: 0, lastReason: null }
}

const SessionContext = createContext<Context | null>(null)
export const WorkbenchProjectContext = createContext<string | null>(null)
export function useWorkbenchProject(): string | null {
  return useContext(WorkbenchProjectContext)
}

export function AppProviders(props: {
  i18n: i18n
  session: ClientSession
  /** Present only in the desktop app. */
  bridge?: BraskitBridge | undefined
  children: ReactNode
}): ReactElement {
  const { session, bridge } = props
  const value = useMemo<Context>(
    () => ({
      session,
      bridge,
      diagnostics: createStore<ConnectionDiagnostics>(() =>
        diagnosticsOf(session.connection.getState()),
      ),
    }),
    [session, bridge],
  )
  useEffect(() => {
    // A retry between the first render and this effect has not been seen by the subscription.
    const current = diagnosticsOf(session.connection.getState())
    if (current.reconnects > value.diagnostics.getState().reconnects)
      value.diagnostics.setState(current)
    return session.connection.subscribe((next, previous) => {
      // Every retry is a new state, even while the status stays the same.
      if (next.status === 'reconnecting' && next !== previous)
        value.diagnostics.setState((state) => ({
          reconnects: state.reconnects + 1,
          lastReason: next.reason,
        }))
    })
  }, [session, value])
  return (
    <I18nextProvider i18n={props.i18n}>
      <SessionContext value={value}>{props.children}</SessionContext>
    </I18nextProvider>
  )
}

function useAppContext(): Context {
  const value = useContext(SessionContext)
  if (!value) throw new Error('This component must be rendered inside AppProviders')
  return value
}

export function useSession(): ClientSession {
  return useAppContext().session
}

/** The desktop bridge; undefined in a browser. */
export function useBridge(): BraskitBridge | undefined {
  return useAppContext().bridge
}

export function useConnection(): ConnectionState {
  return useStore(useAppContext().session.connection)
}

export function useDiagnostics(): ConnectionDiagnostics {
  return useStore(useAppContext().diagnostics)
}
