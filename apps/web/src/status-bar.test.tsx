import { PROTOCOL_VERSION } from '@braskit/contracts'
import type { ClientSession, ConnectionState } from '@braskit/client-core'
import { createI18n } from '@braskit/i18n'
import { act, cleanup, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { AppProviders } from './providers.tsx'
import { StatusBar } from './StatusBar.tsx'

afterEach(cleanup)

const OPEN: ConnectionState = {
  status: 'open',
  server: { name: 'braskit-server', version: '1.2.3' },
  protocol: PROTOCOL_VERSION,
  session: { id: 's', scopes: ['read'] },
}

function setup(language: 'en' | 'ru' = 'en') {
  const connection = createStore<ConnectionState>(() => ({ status: 'connecting', attempt: 1 }))
  const session = { connection } as unknown as ClientSession
  const onOpenServer = vi.fn()
  render(
    <AppProviders i18n={createI18n(language)} session={session}>
      <StatusBar onOpenServer={onOpenServer} />
    </AppProviders>,
  )
  const status = () => screen.getByTestId('connection-status')
  return { connection, onOpenServer, status }
}

test('data-status follows the connection store', () => {
  const { connection, status } = setup()
  expect(status().dataset.status).toBe('connecting')
  const states: ConnectionState[] = [
    OPEN,
    { status: 'reconnecting', attempt: 1, retryAt: 5, reason: 'Connection lost' },
    { status: 'unauthorized', message: 'Authorization failed' },
    { status: 'incompatible', message: 'Unsupported protocol', supported: [PROTOCOL_VERSION + 1] },
    { status: 'disposed' },
  ]
  for (const state of states) {
    act(() => connection.setState(state, true))
    expect(status().dataset.status).toBe(state.status)
  }
})

test('the label is the translated state', () => {
  const { connection, status } = setup()
  expect(status().textContent).toBe('Connecting…')
  act(() => connection.setState(OPEN, true))
  expect(status().textContent).toBe('Connected')
})

test('the server version shows only while connected', () => {
  const { connection } = setup()
  expect(screen.queryByTestId('server-version-label')).toBeNull()
  act(() => connection.setState(OPEN, true))
  expect(screen.getByTestId('server-version-label').textContent).toBe('Server 1.2.3')
  act(() =>
    connection.setState(
      { status: 'reconnecting', attempt: 1, retryAt: 5, reason: 'Connection lost' },
      true,
    ),
  )
  expect(screen.queryByTestId('server-version-label')).toBeNull()
})

test('the label follows the language', () => {
  const { status } = setup('ru')
  expect(status().textContent).toBe(createI18n('ru').t('connection.connecting'))
  expect(status().textContent).not.toBe('Connecting…')
})

test('a click opens the server panel', async () => {
  const { onOpenServer, status } = setup()
  await userEvent.click(status())
  expect(onOpenServer).toHaveBeenCalledTimes(1)
})
