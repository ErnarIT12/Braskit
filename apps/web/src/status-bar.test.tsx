import {
  getDraftCodingAvailability,
  getParallelDraftCodingAvailability,
  getReviewAvailability,
  PROTOCOL_VERSION,
} from '@braskit/contracts'
import type { ClientSession, ConnectionState } from '@braskit/client-core'
import { createI18n } from '@braskit/i18n'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { AppProviders } from './providers.tsx'
import { Connections } from './panels/settings/Connections.tsx'
import { StatusBar } from './StatusBar.tsx'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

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
  const onOpenConnections = vi.fn()
  render(
    <AppProviders i18n={createI18n(language)} session={session}>
      <StatusBar onOpenServer={onOpenServer} onOpenConnections={onOpenConnections} />
    </AppProviders>,
  )
  const status = () => screen.getByTestId('connection-status')
  return { connection, onOpenServer, onOpenConnections, status }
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

test.each(['en', 'ru'] as const)(
  'Review is configuration only and the keyboard shortcut opens settings (%s)',
  async (language) => {
    const { onOpenConnections } = setup(language)
    const i18n = createI18n(language)
    const t = i18n.t.bind(i18n)
    const shortcut = screen.getByRole('button', {
      name: new RegExp(t('shell.statusBar.openConnections')),
    })
    expect(shortcut.textContent).toContain(t('panel.settings.connections.state.unavailable'))
    expect(shortcut.textContent).not.toMatch(/[0-9]/)
    shortcut.focus()
    await userEvent.keyboard('{Enter}')
    expect(onOpenConnections).toHaveBeenCalledTimes(1)
  },
)

test('the footer only reads the provider result already shared with Settings', async () => {
  const connection = createStore<ConnectionState>(() => OPEN)
  const late = Promise.withResolvers<{ configured: boolean }>()
  const call = vi.fn(() => late.promise)
  const session = { connection, rpc: { call } } as unknown as ClientSession
  const open = vi.fn()
  render(
    <AppProviders session={session} i18n={createI18n('en')}>
      <StatusBar onOpenServer={() => {}} onOpenConnections={open} />
      <Connections location={{ isPoppedOut: () => false, onChange: () => () => {} }} />
    </AppProviders>,
  )
  const footer = screen.getByRole('contentinfo', { name: 'Workbench status' })
  const shortcut = within(footer).getByRole('button', { name: /Open connection settings/ })
  expect(shortcut.textContent).toContain('Checking server configuration')
  await act(async () => late.resolve({ configured: true }))
  expect(shortcut.textContent).toContain('Configured on the server')
  await userEvent.click(shortcut)
  expect(open).toHaveBeenCalledOnce()
  expect(call).toHaveBeenCalledExactlyOnceWith(getReviewAvailability, {})
  act(() =>
    connection.setState(
      { status: 'reconnecting', attempt: 1, retryAt: 1, reason: 'offline' },
      true,
    ),
  )
  expect(shortcut.textContent).toContain('Configuration status unavailable')
  expect(footer.textContent).not.toContain('Configured on the server')
  expect(call).toHaveBeenCalledTimes(1)
})

test('Draft Coding setup has a separate named status and manual configuration check; a late result cannot survive reconnect', async () => {
  const connection = createStore<ConnectionState>(() => OPEN)
  const pending = Promise.withResolvers<{ configured: boolean }>()
  const call = vi.fn((method: { name: string }) =>
    method.name === getDraftCodingAvailability.name
      ? pending.promise
      : Promise.resolve({ configured: false }),
  )
  const session = { connection, rpc: { call } } as unknown as ClientSession
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  render(
    <AppProviders session={session} i18n={createI18n('en')}>
      <Connections
        location={{ isPoppedOut: () => false, onChange: () => () => {} }}
        visibility={{ isVisible: () => true, onChange: () => () => {} }}
      />
    </AppProviders>,
  )
  const review = screen.getByRole('status', { name: 'OpenAI Review' })
  const coding = screen.getByRole('status', { name: 'Draft Coding (API)' })
  await screen.findByText('Not configured on this server')
  expect(review.textContent).toBe('Not configured on this server')
  expect(coding.textContent).toBe('Configuration not checked')
  expect(call).toHaveBeenCalledExactlyOnceWith(getReviewAvailability, {})
  await userEvent.click(screen.getByRole('button', { name: 'Check AI modes' }))
  expect(call).toHaveBeenNthCalledWith(2, getDraftCodingAvailability, {})
  expect(call).toHaveBeenNthCalledWith(3, getParallelDraftCodingAvailability, {})
  expect(call).toHaveBeenCalledTimes(3)
  expect(coding.textContent).toBe('Checking server configuration…')
  act(() =>
    connection.setState(
      { status: 'reconnecting', attempt: 1, retryAt: 1, reason: 'offline' },
      true,
    ),
  )
  await act(async () => pending.resolve({ configured: true }))
  expect(coding.textContent).toBe('Configuration status unavailable')
  expect(call).toHaveBeenCalledTimes(3)
})
