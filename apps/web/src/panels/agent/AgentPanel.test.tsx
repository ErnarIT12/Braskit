import { RpcCallError, type ClientSession, type CollectionState } from '@braskit/client-core'
import {
  agentSessionsTopic,
  getReviewAvailability,
  type AgentItem,
  type AgentLivePatch,
  type AgentLiveSnapshot,
  type AgentSession,
} from '@braskit/contracts'
import { createI18n } from '@braskit/i18n'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { AppProviders } from '../../providers.tsx'
import { fakeProjectsSession, project } from '../projects/fake-session.ts'
import { Connections } from '../settings/Connections.tsx'
import { agentPanel } from './AgentPanel.tsx'
import { REVIEW_COMPARE_TEXT_LIMIT } from './compare-review.ts'

afterEach(cleanup)

const first = '00000000-0000-4000-8000-000000000001'
const second = '00000000-0000-4000-8000-000000000002'
const id = '00000000-0000-4000-8000-000000000003'

type Listener = {
  snapshot(page: { items: AgentItem[]; hasMore: boolean }): void
  delta(change: { upsert: AgentItem[]; remove: string[] }): void
}

type LiveListener = {
  snapshot(value: AgentLiveSnapshot): void
  live(value: AgentLivePatch): void
}

function setup(
  readConfiguration: () => Promise<{ configured: boolean }> = async () => ({ configured: true }),
  showConnections = false,
) {
  const { session, store, connection } = fakeProjectsSession([
    project(first, 'Alpha', {
      inspection: { status: 'ok', isGitRepo: true, inspectedAt: null },
    }),
    project(second, 'Beta'),
  ])
  const sessions = createStore<CollectionState<AgentSession>>(() => ({
    status: 'ready',
    ids: [],
    seq: 0,
    byId: {},
  }))
  const unsubscribe = vi.fn()
  let events: Listener
  const subscribe = vi.fn((_topic: unknown, _params: unknown, listener: Listener) => {
    events = listener
    listener.snapshot({ items: [], hasMore: false })
    return unsubscribe
  })
  let liveEvents: LiveListener
  const unsubscribeLive = vi.fn()
  const subscribeLive = vi.fn((_topic: unknown, _params: unknown, listener: LiveListener) => {
    liveEvents = listener
    listener.snapshot({ turnId: null, blocks: [] })
    return unsubscribeLive
  })
  const dispatch = vi.fn(async (def: { name: string }, _input: unknown) => {
    if (def.name === 'agent.session.create') {
      const row = {
        id,
        projectId: first,
        provider: 'openai-review',
        status: 'idle',
        activeTurnId: null,
        requested: { permissionMode: 'read-only', model: null, effort: null },
        queue: { count: 0, paused: false },
      } as AgentSession
      sessions.setState({ ids: [id], byId: { [id]: row } })
      return { position: 1, sessionId: id }
    }
    return { position: 2 }
  })
  const call = vi.fn(readConfiguration)
  const client = {
    ...session,
    collection: (topic: { name: string }) =>
      topic.name === agentSessionsTopic.name ? sessions : store,
    dispatch,
    rpc: { call, subscribe, subscribeLive },
  } as unknown as ClientSession
  const Panel = agentPanel.component
  const { unmount } = render(
    <AppProviders i18n={createI18n('en')} session={client}>
      {showConnections && <Connections />}
      <Panel params={{}} panelId="agent" api={{ setTitle() {}, close() {}, updateParams() {} }} />
    </AppProviders>,
  )
  return {
    call,
    dispatch,
    subscribe,
    unmount,
    unsubscribe,
    connection,
    sessions,
    events: () => events,
    liveEvents: () => liveEvents,
  }
}

const selection = () => screen.getByRole('combobox', { name: 'Choose a project' })
const task = () => screen.getByRole('textbox') as HTMLTextAreaElement
const send = () => screen.getByRole('button', { name: 'Send task' }) as HTMLButtonElement

test('shares one configuration read; an unconfigured server keeps drafts without sending', async () => {
  const { call, dispatch, connection } = setup(async () => ({ configured: false }), true)
  await waitFor(() => expect(call).toHaveBeenCalledExactlyOnceWith(getReviewAvailability, {}))
  await userEvent.selectOptions(selection(), first)
  await userEvent.type(task(), 'Keep this draft.')
  expect(screen.getAllByText('Not configured on this server')).toHaveLength(2)
  expect(send().disabled).toBe(true)
  fireEvent.submit(task().form!)
  expect(dispatch).not.toHaveBeenCalled()

  const link = connection.getState()
  call.mockResolvedValueOnce({ configured: true })
  act(() => {
    connection.setState({ status: 'reconnecting', attempt: 1, retryAt: 0, reason: 'test' }, true)
  })
  expect(send().disabled).toBe(true)
  if (link.status !== 'open') throw new Error('Expected the fixture to be connected')
  act(() => connection.setState({ ...link, session: { ...link.session, id: 'new' } }, true))
  await waitFor(() => expect(send().disabled).toBe(false))
  expect(screen.getByText('Configured on the server')).toBeTruthy()
  expect(call).toHaveBeenCalledTimes(2)
  expect(task().value).toBe('Keep this draft.')
  expect(dispatch).not.toHaveBeenCalled()
})

test('does not enable send for an older server or a late reply from an old connection', async () => {
  const old = Promise.withResolvers<{ configured: boolean }>()
  const read = vi
    .fn(() => old.promise)
    .mockImplementationOnce(() => old.promise)
    .mockRejectedValueOnce(new RpcCallError('unknown_method', 'Unknown method'))
  const { call, connection, dispatch } = setup(read, true)
  await waitFor(() => expect(call).toHaveBeenCalledOnce())
  await userEvent.selectOptions(selection(), first)
  await userEvent.type(task(), 'Do not send on stale configuration.')
  const link = connection.getState()
  if (link.status !== 'open') throw new Error('Expected the fixture to be connected')
  act(() => connection.setState({ ...link, session: { ...link.session, id: 'new' } }, true))
  await waitFor(() =>
    expect(screen.getAllByText('Configuration status unavailable')).toHaveLength(2),
  )
  await act(async () => old.resolve({ configured: true }))
  expect(send().disabled).toBe(true)
  expect(task().value).toBe('Do not send on stale configuration.')
  expect(dispatch).not.toHaveBeenCalled()
  expect(call).toHaveBeenCalledTimes(2)
})

test('a new connection cannot send the draft after an older session creation finishes', async () => {
  const { dispatch, connection } = setup()
  const created = Promise.withResolvers<{ position: number; sessionId: string }>()
  dispatch.mockImplementationOnce(() => created.promise)
  await userEvent.selectOptions(selection(), first)
  await userEvent.type(task(), 'Keep this draft after reconnect.')
  await userEvent.click(send())
  expect(dispatch).toHaveBeenCalledOnce()

  const link = connection.getState()
  if (link.status !== 'open') throw new Error('Expected the fixture to be connected')
  act(() =>
    connection.setState({ status: 'reconnecting', attempt: 1, retryAt: 0, reason: 'test' }, true),
  )
  await act(async () => created.resolve({ position: 1, sessionId: id }))
  expect(dispatch).toHaveBeenCalledOnce()
  expect(task().value).toBe('Keep this draft after reconnect.')
  expect(send().disabled).toBe(true)
  act(() => connection.setState({ ...link, session: { ...link.session, id: 'new' } }, true))
  await waitFor(() => expect(send().disabled).toBe(false))
  const sessions = screen.getByRole('combobox', { name: 'Session' }) as HTMLSelectElement
  expect(sessions.value).toBe('')
  expect(task().value).toBe('Keep this draft after reconnect.')
  expect(dispatch).toHaveBeenCalledOnce()
})

test('closing the panel while creating a session does not send its draft on the same link', async () => {
  const { dispatch, unmount } = setup()
  const created = Promise.withResolvers<{ position: number; sessionId: string }>()
  dispatch.mockImplementationOnce(() => created.promise)
  await userEvent.selectOptions(selection(), first)
  await userEvent.type(task(), 'Do not send when this panel is gone.')
  await userEvent.click(send())
  expect(dispatch).toHaveBeenCalledOnce()

  unmount()
  await act(async () => created.resolve({ position: 1, sessionId: id }))
  expect(dispatch).toHaveBeenCalledOnce()
})

test.each(['acknowledged', 'uncertain'] as const)(
  'reconciles an already issued send after reconnect when %s',
  async (outcome) => {
    const { connection, dispatch } = setup()
    await userEvent.selectOptions(selection(), first)
    await userEvent.type(task(), 'Create the session first.')
    await userEvent.click(send())
    await waitFor(() => expect(task().value).toBe(''))
    expect(dispatch).toHaveBeenCalledTimes(2)

    const ack = Promise.withResolvers<{ position: number }>()
    dispatch.mockImplementationOnce(() => ack.promise)
    const submitted = 'A draft already sent on the earlier connection.'
    await userEvent.type(task(), submitted)
    await userEvent.click(send())
    expect(dispatch).toHaveBeenCalledTimes(3)
    expect(dispatch.mock.calls[2]).toEqual([
      expect.objectContaining({ name: 'agent.message.send' }),
      { sessionId: id, messageId: expect.any(String), mode: 'turn', text: submitted },
    ])

    const link = connection.getState()
    if (link.status !== 'open') throw new Error('Expected the fixture to be connected')
    act(() => connection.setState({ ...link, session: { ...link.session, id: 'new' } }, true))
    await act(async () => {
      if (outcome === 'acknowledged') ack.resolve({ position: 3 })
      else ack.reject(new RpcCallError('timeout', 'Call timed out'))
    })
    if (outcome === 'acknowledged') {
      expect(task().value).toBe('')
      expect(send().disabled).toBe(true)
    } else {
      expect(task().value).toBe(submitted)
      expect(screen.getByRole('alert').textContent).toContain('No confirmation yet.')
    }
    expect(dispatch).toHaveBeenCalledTimes(3)
  },
)

test('creates a session, sends one real command and shows only its transcript', async () => {
  const { dispatch, subscribe, events, unsubscribe } = setup()
  expect(send().disabled).toBe(true)
  await userEvent.selectOptions(selection(), first)
  await userEvent.type(task(), 'Review the README')
  await userEvent.click(send())
  await waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2))
  expect(dispatch.mock.calls[0]).toEqual([
    expect.objectContaining({ name: 'agent.session.create' }),
    { projectId: first, provider: 'openai-review' },
  ])
  expect(dispatch.mock.calls[1]).toEqual([
    expect.objectContaining({ name: 'agent.message.send' }),
    { sessionId: id, messageId: expect.any(String), mode: 'turn', text: 'Review the README' },
  ])
  expect(subscribe).toHaveBeenCalledWith(
    expect.objectContaining({ name: 'agent.transcript' }),
    { sessionId: id },
    expect.any(Object),
  )
  const item: AgentItem = {
    id: first,
    kind: 'assistant_text',
    text: 'Review complete',
    sessionId: id,
    seq: 1,
    createdAt: '2026-12-09T10:00:00.000Z',
    parentToolCallItemId: null,
    turnId: null,
  }
  act(() =>
    events().delta({
      upsert: [item, { ...item, sessionId: second, text: 'Other' }],
      remove: [],
    }),
  )
  expect(screen.getByRole('log').textContent).toContain('Review complete')
  expect(screen.queryByText('Other')).toBeNull()
  await userEvent.selectOptions(selection(), second)
  expect(unsubscribe).toHaveBeenCalledOnce()
  expect(screen.queryByText('Review complete')).toBeNull()
})

test('shows only provisional assistant text and replaces it with the durable answer', async () => {
  const { connection, events, liveEvents, sessions } = setup()
  await userEvent.selectOptions(selection(), first)
  await userEvent.type(task(), 'Give me a review')
  await userEvent.click(send())
  const turnId = '00000000-0000-4000-8000-000000000004'
  act(() =>
    sessions.setState({
      byId: {
        [id]: { ...sessions.getState().byId[id]!, activeTurnId: turnId },
      },
    }),
  )
  const block = {
    itemId: second,
    kind: 'assistant_text' as const,
    text: '<b>Work in progress</b>',
    parentToolCallItemId: null,
  }
  act(() => liveEvents().live({ turnId, reset: true, append: [block], end: [] }))
  const preview = screen.getByTestId('agent-live-preview')
  expect(preview.textContent).toContain(block.text)
  expect(preview.querySelector('b')).toBeNull()
  const opened = connection.getState()
  act(() => connection.setState({ status: 'connecting', attempt: 2 }, true))
  expect(screen.queryByTestId('agent-live-preview')).toBeNull()
  act(() => connection.setState(opened, true))
  act(() => liveEvents().live({ turnId: first, reset: true, append: [block], end: [] }))
  expect(screen.queryByTestId('agent-live-preview')).toBeNull()
  act(() => liveEvents().live({ turnId, reset: true, append: [block], end: [] }))
  expect(screen.queryByTestId('agent-live-preview')).not.toBeNull()
  act(() =>
    events().delta({
      upsert: [
        {
          id: block.itemId,
          sessionId: id,
          turnId,
          seq: 1,
          createdAt: '2026-12-09T10:00:00.000Z',
          parentToolCallItemId: null,
          kind: block.kind,
          text: 'Final answer',
        },
      ],
      remove: [],
    }),
  )
  expect(screen.queryByTestId('agent-live-preview')).toBeNull()
  expect(screen.getByText('Final answer')).toBeTruthy()
  act(() => liveEvents().live({ turnId, reset: false, append: [block], end: [] }))
  expect(screen.queryByTestId('agent-live-preview')).toBeNull()
})

test('keeps the task and reports a missing provider without sending a message', async () => {
  const { dispatch } = setup()
  dispatch.mockRejectedValueOnce(
    new RpcCallError('rejected', 'Unavailable', { reason: 'provider_unknown' }),
  )
  await userEvent.selectOptions(selection(), first)
  await userEvent.type(task(), 'Review this text')
  await userEvent.click(send())
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('OpenAI Review is not configured on this server.')
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect(task().value).toBe('Review this text')
  await userEvent.selectOptions(selection(), second)
  expect(task().value).toBe('')
  await userEvent.type(task(), 'Review this plain text')
  // Text-only review has no reason to restrict the chooser to Git repositories.
  expect(send().disabled).toBe(false)
  await userEvent.selectOptions(selection(), first)
  expect(task().value).toBe('Review this text')
})

test('discloses text sharing and separate API billing before any task is sent', async () => {
  const { dispatch } = setup()
  await userEvent.selectOptions(selection(), first)
  expect(screen.getByText('OpenAI Review')).toBeTruthy()
  const id = task().getAttribute('aria-describedby') ?? ''
  const disclosure = document.getElementById(id)?.textContent
  expect(disclosure).toContain('Each review is independent.')
  expect(disclosure).toContain('Only the text you submit is sent to OpenAI.')
  expect(disclosure).toContain('No access to local files, tools, or past messages.')
  expect(disclosure).toContain('OpenAI API usage is billed separately.')
  expect(dispatch).not.toHaveBeenCalled()
})

test('does not dispatch when the connection goes away', async () => {
  const { connection, dispatch } = setup()
  await userEvent.selectOptions(selection(), first)
  await userEvent.type(task(), 'Review')
  act(() => connection.setState({ status: 'connecting', attempt: 2 }, true))
  expect(send().disabled).toBe(true)
  await userEvent.keyboard('{Control>}{Enter}{/Control}')
  expect(dispatch).not.toHaveBeenCalled()
})

test('reports a failed turn even when the session is idle again', async () => {
  const { events } = setup()
  await userEvent.selectOptions(selection(), first)
  await userEvent.type(task(), 'Review these notes')
  await userEvent.click(send())
  await screen.findByRole('log')
  const failure: AgentItem = {
    id: first,
    kind: 'turn_end',
    sessionId: id,
    seq: 1,
    createdAt: '2026-12-09T10:00:00.000Z',
    parentToolCallItemId: null,
    turnId: null,
    outcome: 'failed',
    durationMs: null,
    usage: null,
    costUsd: null,
    error: { code: 'agent_failed', message: 'Agent turn failed.' },
  }
  act(() => events().delta({ upsert: [failure], remove: [] }))
  expect(screen.getByRole('alert').textContent).toContain('Turn failed: Try again.')
  expect(screen.queryByText('Turn completed')).toBeNull()
})

test('retries only an explicit failed review without sending or consuming the separate draft', async () => {
  const { events, dispatch } = setup()
  const user = userEvent.setup()
  await user.selectOptions(selection(), first)
  await user.type(task(), 'Review these notes')
  await user.click(send())
  await screen.findByRole('log')
  const begin = {
    id: first,
    sessionId: id,
    seq: 1,
    createdAt: '2026-12-09T10:00:00.000Z',
    parentToolCallItemId: null,
  }
  const failure: AgentItem = {
    ...begin,
    kind: 'turn_end',
    turnId: second,
    outcome: 'failed',
    durationMs: null,
    usage: null,
    costUsd: null,
    error: { code: 'agent_failed', message: 'Agent turn failed.' },
  }
  act(() => events().delta({ upsert: [failure], remove: [] }))
  const retry = await screen.findByRole('button', { name: 'Retry failed task' })
  await user.type(task(), 'Separate unsent text')
  const ack = Promise.withResolvers<{ position: number; messageId: string }>()
  dispatch.mockImplementationOnce(() => ack.promise)
  await user.click(retry)
  await user.click(screen.getByRole('button', { name: 'Retrying…' }))
  expect(dispatch).toHaveBeenCalledTimes(3)
  expect(dispatch.mock.calls[2]).toEqual([
    expect.objectContaining({ name: 'agent.turn.retry' }),
    { sessionId: id, turnId: second },
  ])
  expect(send().disabled).toBe(true)
  expect(task().value).toBe('Separate unsent text')
  await act(async () => ack.resolve({ position: 3, messageId: 'fixture' }))
  expect(
    (screen.getByRole('button', { name: 'Retry failed task' }) as HTMLButtonElement).disabled,
  ).toBe(true)
  act(() =>
    events().delta({
      upsert: [{ ...failure, id: id, seq: 2, turnId: id, outcome: 'success', error: null }],
      remove: [],
    }),
  )
  expect(screen.queryByRole('button', { name: 'Retry failed task' })).toBeNull()
  expect(screen.getByRole('alert').textContent).toContain('Turn failed')
  expect(task().value).toBe('Separate unsent text')
})

test('compares only a successful durable reply and clears the local original', async () => {
  const { connection, events, liveEvents, sessions, dispatch, subscribe } = setup()
  const user = userEvent.setup()
  await user.selectOptions(selection(), first)
  await user.type(task(), 'Give me a review')
  await user.click(send())
  const failedTurn = '00000000-0000-4000-8000-000000000004'
  const successfulTurn = '00000000-0000-4000-8000-000000000005'
  const failedItem = '00000000-0000-4000-8000-000000000006'
  const successfulItem = '00000000-0000-4000-8000-000000000007'
  const compareButton = () => screen.queryByRole('button', { name: 'Compare with original' })
  const base = {
    sessionId: id,
    createdAt: '2026-12-09T10:00:00.000Z',
    parentToolCallItemId: null,
  }
  act(() =>
    sessions.setState({
      byId: { [id]: { ...sessions.getState().byId[id]!, activeTurnId: failedTurn } },
    }),
  )
  act(() =>
    liveEvents().live({
      turnId: failedTurn,
      reset: true,
      append: [
        {
          itemId: failedItem,
          kind: 'assistant_text',
          text: 'Provisional reply',
          parentToolCallItemId: null,
        },
      ],
      end: [],
    }),
  )
  expect(screen.getByTestId('agent-live-preview').textContent).toContain('Provisional reply')
  expect(compareButton()).toBeNull()

  const failed: AgentItem = {
    ...base,
    id: first,
    kind: 'turn_end',
    seq: 2,
    turnId: failedTurn,
    outcome: 'failed',
    durationMs: null,
    usage: null,
    costUsd: null,
    error: { code: 'agent_failed', message: 'Agent turn failed.' },
  }
  act(() =>
    events().delta({
      upsert: [
        {
          ...base,
          id: failedItem,
          kind: 'assistant_text',
          seq: 1,
          turnId: failedTurn,
          text: 'Reply on a failed turn',
        },
        failed,
      ],
      remove: [],
    }),
  )
  expect(compareButton()).toBeNull()
  const reply = '<b>Reviewed text</b>'
  act(() =>
    events().delta({
      upsert: [
        {
          ...base,
          id: successfulItem,
          kind: 'assistant_text',
          seq: 3,
          turnId: successfulTurn,
          text: reply,
        },
        {
          ...failed,
          id: second,
          seq: 4,
          turnId: successfulTurn,
          outcome: 'success',
          error: null,
        },
      ],
      remove: [],
    }),
  )
  const original = () => screen.getByRole('textbox', { name: 'Original text' })
  const action = () => screen.getByRole('button', { name: /^Compare$/ })
  const dispatchCount = dispatch.mock.calls.length
  const subscriptionCount = subscribe.mock.calls.length
  await user.click(compareButton()!)
  await user.type(original(), '<strong>Private original</strong>')
  await user.click(action())
  const diff = screen.getByTestId('review-comparison-diff')
  expect(diff.textContent).toBe('− <strong>Private original</strong>\n+ ' + reply + '\n')
  expect(diff.querySelector('b, strong')).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Reset' }))
  expect((original() as HTMLTextAreaElement).value).toBe('')
  expect(screen.queryByTestId('review-comparison-diff')).toBeNull()
  fireEvent.change(original(), { target: { value: 'x'.repeat(REVIEW_COMPARE_TEXT_LIMIT + 1) } })
  expect(screen.getByText(/Compare up to/)).not.toBeNull()
  expect((original() as HTMLTextAreaElement).value).toBe('')
  expect((action() as HTMLButtonElement).disabled).toBe(true)
  await user.type(original(), reply)
  await user.click(action())
  expect(screen.getByText('No line changes.')).not.toBeNull()
  await user.click(screen.getByRole('button', { name: /^Close$/ }))
  await user.click(compareButton()!)
  expect((original() as HTMLTextAreaElement).value).toBe('')
  expect(screen.queryByText('No line changes.')).toBeNull()
  // Losing the source session unmounts the dialog and its original; compare never dispatches.
  await user.type(original(), 'Private input before session changes')
  act(() => sessions.setState({ ids: [], byId: {} }))
  expect(screen.queryByRole('dialog', { name: 'Compare with original' })).toBeNull()
  expect(dispatch.mock.calls).toHaveLength(dispatchCount)
  expect(subscribe.mock.calls).toHaveLength(subscriptionCount)
  expect(connection.getState().status).toBe('open')
})
