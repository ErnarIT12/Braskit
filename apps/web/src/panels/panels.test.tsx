import { PROTOCOL_VERSION } from '@braskit/contracts'
import { act, cleanup, render, screen } from '@testing-library/react'
import { createI18n } from '@braskit/i18n'
import type { ClientSession, ConnectionState } from '@braskit/client-core'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { AppProviders } from '../providers.tsx'
import { serverPanel } from './server.tsx'

afterEach(cleanup)

const OPEN: ConnectionState = {
  status: 'open',
  server: { name: 'braskit-server', version: '1.2.3' },
  protocol: PROTOCOL_VERSION,
  session: { id: 'session-1', scopes: ['read', 'write'] },
}

function setup(initial: ConnectionState = OPEN) {
  const connection = createStore<ConnectionState>(() => initial)
  const reconnectNow = vi.fn()
  const session = { connection, reconnectNow } as unknown as ClientSession
  const Panel = serverPanel.component
  render(
    <AppProviders i18n={createI18n('en')} session={session}>
      <Panel params={{}} panelId="server" api={{ setTitle() {}, close() {}, updateParams() {} }} />
    </AppProviders>,
  )
  return { connection, reconnectNow }
}

test('the server panel shows what the server told in its welcome', () => {
  setup()
  expect(screen.getByTestId('server-name').textContent).toBe('braskit-server')
  expect(screen.getByTestId('server-version').textContent).toBe('1.2.3')
  expect(screen.getByTestId('server-protocol').textContent).toBe(String(PROTOCOL_VERSION))
  expect(screen.getByTestId('server-session').textContent).toBe('session-1')
  expect(screen.getByTestId('server-scopes').textContent).toBe('read, write')
  expect(screen.getByTestId('server-attempts').textContent).toBe('0')
  expect(screen.getByTestId('server-reason').textContent).toBe('None')
})

test('the server panel counts reconnect attempts and keeps the last reason', () => {
  const { connection } = setup()
  act(() =>
    connection.setState(
      { status: 'reconnecting', attempt: 1, retryAt: 1, reason: 'Connection lost' },
      true,
    ),
  )
  act(() =>
    connection.setState(
      { status: 'reconnecting', attempt: 2, retryAt: 2, reason: 'Handshake timed out' },
      true,
    ),
  )
  act(() => connection.setState(OPEN, true))
  expect(screen.getByTestId('server-attempts').textContent).toBe('2')
  expect(screen.getByTestId('server-reason').textContent).toBe('Handshake timed out')
  expect(screen.getByTestId('server-version').textContent).toBe('1.2.3')
})

test('the server panel has no server details while connecting', () => {
  setup({ status: 'connecting', attempt: 1 })
  expect(screen.getByTestId('server-version').textContent).toBe('None')
  expect(screen.getByTestId('server-status').textContent).toBe('Connecting…')
})

test('the reconnect button asks the session to reconnect now', async () => {
  const { reconnectNow } = setup()
  await userEvent.click(screen.getByRole('button', { name: 'Reconnect' }))
  expect(reconnectNow).toHaveBeenCalledTimes(1)
})

test('the server panel counts a retry that happened before it was shown', () => {
  setup({ status: 'reconnecting', attempt: 2, retryAt: 9, reason: 'Connection failed' })
  expect(screen.getByTestId('server-attempts').textContent).toBe('2')
  expect(screen.getByTestId('server-reason').textContent).toBe('Connection failed')
})
