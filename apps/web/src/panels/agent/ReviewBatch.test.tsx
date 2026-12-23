import { RpcCallError, type ClientSession } from '@braskit/client-core'
import {
  getReviewAvailability,
  getReviewBatch,
  getReviewBatchSupport,
  startReviewBatch,
  type ReviewBatchLink,
} from '@braskit/contracts'
import { createI18n, resources } from '@braskit/i18n'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { AppProviders } from '../../providers.tsx'
import { DraftMarkersContext } from '../../project-switch/context.ts'
import { createDraftMarkers } from '../../project-switch/drafts.ts'
import { fakeProjectsSession } from '../projects/fake-session.ts'
import { Connections } from '../settings/Connections.tsx'
import { ReviewBatch } from './ReviewBatch.tsx'

afterEach(cleanup)

const alpha = '00000000-0000-4000-8000-000000000001'
const beta = '00000000-0000-4000-8000-000000000002'
const first = '00000000-0000-4000-8000-000000000003'
const second = '00000000-0000-4000-8000-000000000004'
const sessionIds: ReviewBatchLink['sessionIds'] = [first, second]

function setup(
  options: { supported?: boolean; lost?: boolean; controls?: boolean; language?: 'ru' | 'en' } = {},
) {
  const markers = createDraftMarkers()
  const f = fakeProjectsSession([])
  const openSession = vi.fn()
  let receipt: ReviewBatchLink | null = null
  const call = vi.fn(async (definition: { name: string }, input: unknown) => {
    switch (definition.name) {
      case getReviewAvailability.name:
        return { configured: true }
      case getReviewBatchSupport.name:
        if (options.supported === false) throw new RpcCallError('unknown_method', 'Unavailable')
        return { status: 'configured' }
      case startReviewBatch.name: {
        if (options.lost) throw new RpcCallError('timeout', 'Synthetic lost acknowledgement')
        const params = startReviewBatch.params.parse(input)
        receipt = { runId: params.runId, projectId: params.projectId, sessionIds }
        return receipt
      }
      case getReviewBatch.name:
        return receipt
          ? { kind: 'found', receipt, phases: ['completed', 'failed'] }
          : { kind: 'unknown' }
      default:
        throw new Error('Unexpected fake RPC')
    }
  })
  const session = { ...f.session, rpc: { call } } as unknown as ClientSession
  const i18n = createI18n(options.language ?? 'en')
  const listeners = new Set<(outside: boolean) => void>()
  let outside = false
  const location = {
    isPoppedOut: () => outside,
    onChange(listener: (value: boolean) => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
  function move(value: boolean) {
    outside = value
    for (const listener of listeners) listener(value)
  }
  const panel = (projectId: string, current = session) => (
    <AppProviders session={current} i18n={i18n}>
      {options.controls && <Connections location={location} />}
      <DraftMarkersContext value={markers}>
        <ReviewBatch
          key={projectId}
          projectId={projectId}
          location={location}
          canRead
          canStart
          maySendNow={() => true}
          sessions={sessionIds.map((sessionId) => ({
            id: sessionId,
            status: 'idle' as const,
            nextSeq: 0,
            activeTurnId: null,
          }))}
          openSession={openSession}
        />
      </DraftMarkersContext>
    </AppProviders>
  )
  const view = render(panel(alpha))
  const sends = () => call.mock.calls.filter(([def]) => def.name === startReviewBatch.name)
  return {
    ...view,
    markers,
    sends,
    panel,
    openSession,
    call,
    move,
    session,
    connection: f.connection,
  }
}

async function prepare() {
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Parallel text review' }))
  fireEvent.change(await screen.findByRole('textbox', { name: 'Review 1' }), {
    target: { value: 'First review text' },
  })
  fireEvent.change(screen.getByRole('textbox', { name: 'Review 2' }), {
    target: { value: 'Second review text' },
  })
  return user
}

test('explicit consent sends the pair and each link opens its actual session', async () => {
  const h = setup()
  expect(h.sends()).toEqual([])
  const user = await prepare()
  const send = screen.getByRole('button', { name: 'Send two text reviews' }) as HTMLButtonElement
  expect(send.disabled).toBe(true)
  expect(h.sends()).toEqual([])
  await user.click(screen.getByRole('checkbox'))
  expect(send.disabled).toBe(false)
  await user.click(send)
  await screen.findByText('Completed')
  expect(screen.getByText('Failed')).toBeTruthy()
  expect(h.sends()).toHaveLength(1)
  expect(h.sends()[0]?.[1]).toMatchObject({
    projectId: alpha,
    acknowledged: true,
    texts: ['First review text', 'Second review text'],
  })
  await user.click(screen.getByRole('button', { name: 'Open Review 2 transcript' }))
  expect(h.openSession).toHaveBeenCalledExactlyOnceWith(second)
  h.rerender(h.panel(beta))
  await user.click(screen.getByRole('button', { name: 'Parallel text review' }))
  expect(await screen.findByRole('textbox', { name: 'Review 1' })).toBeTruthy()
  expect(screen.queryByText('Completed')).toBeNull()
  expect(h.sends()).toHaveLength(1)
})

test('a lost acknowledgement never resends on refresh or closing and reopening', async () => {
  const h = setup({ lost: true })
  const user = await prepare()
  await user.click(screen.getByRole('checkbox'))
  await user.click(screen.getByRole('button', { name: 'Send two text reviews' }))
  await screen.findByText(/^Group status is unknown/)
  await user.click(screen.getByRole('button', { name: 'Check status' }))
  await user.click(screen.getByRole('button', { name: 'Parallel text review' }))
  await user.click(screen.getByRole('button', { name: 'Parallel text review' }))
  await screen.findByText(/^Group status is unknown/)
  expect(screen.queryByRole('button', { name: 'Send two text reviews' })).toBeNull()
  expect(h.sends()).toHaveLength(1)
})

test('an older server stays unavailable with Russian copy and no fallback', async () => {
  const h = setup({ supported: false, language: 'ru' })
  const copy = resources.ru.translation.panel.reviewBatch
  expect(copy.title).toMatch(/\p{Script=Cyrillic}/u)
  await userEvent.click(screen.getByRole('button', { name: copy.title }))
  expect(await screen.findByText(copy.unavailable)).toBeTruthy()
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(h.sends()).toEqual([])
})

test('popout disables the composer and a same-cycle return discards text and consent', async () => {
  const h = setup()
  const user = await prepare()
  await user.click(screen.getByRole('checkbox'))
  act(() => h.move(true))
  const button = screen.getByRole('button', { name: 'Parallel text review' }) as HTMLButtonElement
  expect(button.disabled).toBe(true)
  expect(screen.getByText('Open parallel text review in the main workbench window.')).toBeTruthy()
  expect(screen.queryByRole('textbox')).toBeNull()
  act(() => h.move(false))
  await prepare()
  await user.click(screen.getByRole('checkbox'))
  act(() => {
    h.move(true)
    h.move(false)
  })
  expect(screen.queryByRole('textbox')).toBeNull()
  await user.click(button)
  const textarea = (await screen.findByRole('textbox', { name: 'Review 1' })) as HTMLTextAreaElement
  const consent = screen.getByRole('checkbox') as HTMLInputElement
  expect(textarea.value).toBe('')
  expect(consent.checked).toBe(false)
  expect(h.sends()).toEqual([])
})

test('a replacement client on the same project never receives the old run ID', async () => {
  const h = setup()
  const user = await prepare()
  await user.click(screen.getByRole('checkbox'))
  await user.click(screen.getByRole('button', { name: 'Send two text reviews' }))
  await screen.findByText('Completed')
  const nextCall = vi.fn(async (definition: { name: string }) => {
    if (definition.name === getReviewAvailability.name) return { configured: true }
    if (definition.name === getReviewBatchSupport.name) return { status: 'configured' }
    throw Error('Unexpected RPC to replacement client')
  })
  // Same connection object by design, so the ClientSession fence must be doing the work.
  const replacement = { ...h.session, rpc: { call: nextCall } } as unknown as ClientSession
  h.rerender(h.panel(alpha, replacement))
  expect(await screen.findByRole('textbox', { name: 'Review 1' })).toBeTruthy()
  expect(screen.queryByText('Completed')).toBeNull()
  expect(nextCall.mock.calls.some(([def]) => def.name === getReviewBatch.name)).toBe(false)
})

test('a same-client reconnect hides old phases and resumes with a status read only', async () => {
  const h = setup()
  const user = await prepare()
  await user.click(screen.getByRole('checkbox'))
  await user.click(screen.getByRole('button', { name: 'Send two text reviews' }))
  await screen.findByText('Completed')
  const before = h.connection.getState()
  if (before.status !== 'open') throw Error('Expected the synthetic open connection')
  act(() => h.connection.setState({ status: 'connecting', attempt: 1 }, true))
  expect(screen.queryByText('Completed')).toBeNull()
  act(() => h.connection.setState({ ...before, session: { ...before.session, id: 'new' } }, true))
  expect(await screen.findByText('Completed')).toBeTruthy()
  expect(h.sends()).toHaveLength(1)
})

test('paired consent alone guards a project switch and leaving its panel releases the hold', async () => {
  const h = setup()
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Parallel text review' }))
  await screen.findByRole('textbox', { name: 'Review 1' })
  const consent = screen.getByRole('checkbox')
  expect(h.markers.current()).toBeNull()
  await user.click(consent)
  expect(h.markers.current()).not.toBeNull()
  await user.click(consent)
  expect(h.markers.current()).toBeNull()
  fireEvent.change(screen.getByRole('textbox', { name: 'Review 2' }), {
    target: { value: 'Unsent' },
  })
  expect(h.markers.current()).not.toBeNull()
  act(() => h.move(true))
  expect(h.markers.current()).toBeNull()
  expect(h.sends()).toEqual([])
})

test('paused paired reviews stay editable, keep consent, never submit on toggles, and pause survives project/reconnect', async () => {
  const h = setup({ controls: true })
  const user = await prepare()
  const strings = resources.en.translation.panel
  const pause = () =>
    screen.getByRole('checkbox', { name: strings.settings.connections.pause }) as HTMLInputElement
  const consent = screen.getByRole('checkbox', {
    name: strings.reviewBatch.accept,
  }) as HTMLInputElement
  const send = screen.getByRole('button', { name: strings.reviewBatch.send }) as HTMLButtonElement
  const left = screen.getByRole('textbox', { name: 'Review 1' }) as HTMLTextAreaElement
  await user.click(consent)
  expect(send.disabled).toBe(false)
  const calls = h.call.mock.calls.length
  await user.click(pause())
  await user.click(send)
  if (!left.form) throw Error('Expected paired Review composer')
  fireEvent.submit(left.form)
  expect(send.disabled).toBe(true)
  expect(consent.checked).toBe(true)
  expect(left.value).toBe('First review text')
  expect(h.sends()).toEqual([])
  expect(h.call).toHaveBeenCalledTimes(calls)
  await user.click(pause())
  expect(send.disabled).toBe(false)
  expect(consent.checked).toBe(true)
  expect(h.sends()).toEqual([])
  await user.click(pause())
  h.rerender(h.panel(beta))
  expect(pause().checked).toBe(true)
  const old = h.connection.getState()
  act(() => h.connection.setState({ status: 'connecting', attempt: 1 }, true))
  act(() => h.connection.setState(old, true))
  expect(pause().checked).toBe(true)
  expect(h.sends()).toEqual([])
  h.unmount()
  setup({ controls: true })
  expect(pause().checked).toBe(false)
})
