import type { ConnectionState } from '@braskit/client-core'
import type { PanelWindowLocation } from '@braskit/workbench'
import type { RefObject } from 'react'
import type { PrivateReplacementTarget } from './useReplacementTarget.tsx'

export type OpenCodingConnection = Extract<ConnectionState, { status: 'open' }>
export type CodingPanelProps = {
  available: boolean
  root: RefObject<HTMLElement | null>
  draftRef: RefObject<HTMLTextAreaElement | null>
  location: PanelWindowLocation | undefined
  createTarget(button: HTMLButtonElement): PrivateReplacementTarget | null
}

// Solo and paired requests share the same strictly increasing, exact-link admission sequence.
const sequences = new WeakMap<OpenCodingConnection, number>()
export function nextCodingSequence(connection: OpenCodingConnection): number {
  const sequence = (sequences.get(connection) ?? 0) + 1
  sequences.set(connection, sequence)
  return sequence
}

// Public solo and paired run IDs share one namespace on the exact connection.
// Reserve before publishing any control capable of canceling the ID, even if start fails.
const namedRuns = new WeakMap<OpenCodingConnection, Set<string>>()
export function reserveCodingRunId(connection: OpenCodingConnection, id: string): boolean {
  let seen = namedRuns.get(connection)
  if (!seen) {
    seen = new Set()
    namedRuns.set(connection, seen)
  }
  if (seen.size >= 256 || seen.has(id)) return false
  seen.add(id)
  return true
}

export function writableCodingConnection(
  connection: ConnectionState,
): connection is OpenCodingConnection {
  return (
    connection.status === 'open' &&
    connection.session.scopes.includes('read') &&
    connection.session.scopes.includes('write')
  )
}

export function insideCodingPanel(root: CodingPanelProps['root'], control: HTMLElement | null) {
  return (
    !!control?.isConnected &&
    control.ownerDocument === window.document &&
    root.current?.isConnected === true &&
    root.current.ownerDocument === window.document &&
    root.current.contains(control)
  )
}
