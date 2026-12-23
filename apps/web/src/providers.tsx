import type { ClientSession, ConnectionState } from '@braskit/client-core'
import { getReviewAvailability, type BraskitBridge } from '@braskit/contracts'
import type { i18n } from '@braskit/i18n'
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from 'react'
import { I18nextProvider } from 'react-i18next'
import { useStore } from 'zustand'
import { createStore, type StoreApi } from 'zustand/vanilla'
import { createReviewSendingControl } from './review-sending.ts'
import type { createConnectionsShortcut } from './panels/settings/connections-shortcut.ts'
import {
  observeReviewConfiguration,
  reviewConfigurationFor,
  type ReviewConfiguration,
  type ReviewConfigurationResult,
} from './review-configuration.ts'

/** What the server panel shows beyond the current state: how often and why the link broke. */
export type ConnectionDiagnostics = { reconnects: number; lastReason: string | null }

type Context = {
  session: ClientSession
  bridge: BraskitBridge | undefined
  sending: ReturnType<typeof createReviewSendingControl>
  diagnostics: StoreApi<ConnectionDiagnostics>
}
/** The session starts before the first render, so the first retries may already have happened. */
function diagnosticsOf(state: ConnectionState): ConnectionDiagnostics {
  return state.status === 'reconnecting'
    ? { reconnects: state.attempt, lastReason: state.reason }
    : { reconnects: 0, lastReason: null }
}

const SessionContext = createContext<Context | null>(null)
const ReviewConfigurationContext = createContext<ReviewConfiguration>('unavailable')
export const ConnectionsShortcutContext = createContext<ReturnType<
  typeof createConnectionsShortcut
> | null>(null)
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
  const [sending] = useState(createReviewSendingControl)
  const connection = useStore(session.connection)
  const reviewGeneration = useMemo(() => ({}), [session, connection])
  const [report, setReport] = useState<{ generation: object; result: ReviewConfigurationResult }>()
  const review = reviewConfigurationFor(
    connection,
    report?.generation === reviewGeneration ? report.result : undefined,
  )
  useEffect(
    () =>
      observeReviewConfiguration(
        connection,
        session.connection.getState,
        () => session.rpc.call(getReviewAvailability, {}),
        (result) => setReport({ generation: reviewGeneration, result }),
      ),
    [connection, reviewGeneration, session],
  )
  const value = useMemo<Context>(
    () => ({
      session,
      bridge,
      sending,
      diagnostics: createStore<ConnectionDiagnostics>(() =>
        diagnosticsOf(session.connection.getState()),
      ),
    }),
    [session, bridge, sending],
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
      <SessionContext value={value}>
        <ReviewConfigurationContext value={review}>{props.children}</ReviewConfigurationContext>
      </SessionContext>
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

export function useReviewConfiguration(): ReviewConfiguration {
  return useContext(ReviewConfigurationContext)
}

export function useDiagnostics(): ConnectionDiagnostics {
  return useStore(useAppContext().diagnostics)
}

export function useReviewSending() {
  const control = useAppContext().sending
  const snapshot = useSyncExternalStore(control.subscribe, control.snapshot)
  return { control, snapshot }
}
