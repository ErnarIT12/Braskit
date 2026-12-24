import { RpcCallError, type ClientSession, type CollectionState } from '@braskit/client-core'
import {
  agentSessionsTopic,
  getReviewAvailability,
  getReviewBatchSupport,
  listReviewBatches,
  type ReviewBatchHistory,
  getProjectReviewTokenUsage,
  getReviewTokenUsage,
  type ProjectReviewTokenUsage,
  startReviewBatch,
  type ReviewTokenUsage,
  type AgentItem,
  type AgentLivePatch,
  type AgentLiveSnapshot,
  AgentSession,
} from '@braskit/contracts'
import { createI18n, resources } from '@braskit/i18n'
import type { PanelWindowLocation } from '@braskit/workbench'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { AppProviders, WorkbenchProjectContext } from '../../providers.tsx'
import { DraftMarkersContext } from '../../project-switch/context.ts'
import { createDraftMarkers } from '../../project-switch/drafts.ts'
import { fakeProjectsSession, NOW, project } from '../projects/fake-session.ts'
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
  resumed(from: number): void
}

type LiveListener = {
  snapshot(value: AgentLiveSnapshot): void
  live(value: AgentLivePatch): void
}

function setup(
  readConfiguration: () => Promise<{ configured: boolean }> = async () => ({ configured: true }),
  showConnections = false,
  language: 'en' | 'ru' = 'en',
  workbenchProject: string | null = null,
  windowLocation: PanelWindowLocation | null = dockedLocation(),
) {
  const markers = createDraftMarkers()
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
        createdAt: NOW,
      } as AgentSession
      sessions.setState({ ids: [id], byId: { [id]: row } })
      return { position: 1, sessionId: id }
    }
    return { position: 2 }
  })
  const call = vi.fn((_definition: { name: string }, _params: unknown) => readConfiguration())
  const usageCall = vi.fn(
    async (_definition: { name: string }, _params: unknown): Promise<ReviewTokenUsage> => ({
      kind: 'unavailable',
    }),
  )
  const projectUsageCall = vi.fn(async (_params: unknown): Promise<ProjectReviewTokenUsage> => ({
    kind: 'unavailable',
  }))
  const startBatch = vi.fn(async (_params: unknown) => {
    throw new Error('Unexpected paired review start')
  })
  const historyCall = vi.fn(async (_params: unknown): Promise<ReviewBatchHistory> => ({
    kind: 'ready',
    items: [],
    more: false,
  }))
  function rpcCall(definition: { name: string }, params: unknown) {
    if (definition.name === getReviewBatchSupport.name)
      return Promise.resolve({ status: 'configured' })
    if (definition.name === startReviewBatch.name) return startBatch(params)
    if (definition.name === listReviewBatches.name) return historyCall(params)
    if (definition.name === getReviewAvailability.name) return call(definition, params)
    if (definition.name === getProjectReviewTokenUsage.name) return projectUsageCall(params)
    if (definition.name === getReviewTokenUsage.name) return usageCall(definition, params)
    throw new Error('Unexpected test RPC')
  }
  const client = {
    ...session,
    collection: (topic: { name: string }) =>
      topic.name === agentSessionsTopic.name ? sessions : store,
    dispatch,
    rpc: { call: rpcCall, subscribe, subscribeLive },
  } as unknown as ClientSession
  const Panel = agentPanel.component
  const { unmount } = render(
    <AppProviders i18n={createI18n(language)} session={client}>
      {showConnections && <Connections location={windowLocation ?? undefined} />}
      <WorkbenchProjectContext value={workbenchProject}>
        <DraftMarkersContext value={markers}>
          <Panel
            params={{}}
            panelId="agent"
            api={{
              setTitle() {},
              close() {},
              updateParams() {},
              ...(windowLocation && { windowLocation }),
            }}
          />
        </DraftMarkersContext>
      </WorkbenchProjectContext>
    </AppProviders>,
  )
  return {
    markers,
    call,
    startBatch,
    historyCall,
    usageCall,
    projectUsageCall,
    dispatch,
    subscribe,
    unmount,
    unsubscribe,
    connection,
    projects: store,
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
  const { events, dispatch } = setup(undefined, true)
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
  const pause = screen.getByRole('checkbox', {
    name: resources.en.translation.panel.settings.connections.pause,
  })
  await user.click(pause)
  expect((retry as HTMLButtonElement).disabled).toBe(true)
  await user.click(retry)
  expect(dispatch).toHaveBeenCalledTimes(2)
  expect(task().value).toBe('Separate unsent text')
  await user.click(pause)
  expect(dispatch).toHaveBeenCalledTimes(2)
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

test('shows project-scoped review activity from existing subscriptions without exposing transcript text', async () => {
  const { dispatch, subscribe, sessions, events, connection } = setup()
  const alphaId = '11111111-0000-4000-8000-111111111111'
  const betaId = '22222222-0000-4000-8000-222222222222'
  const alpha = {
    id: alphaId,
    projectId: first,
    title: 'Alpha review',
    provider: 'openai-review',
    status: 'running',
    lastActivityAt: '2026-12-09T10:00:00.000Z',
  } as AgentSession
  const beta = {
    ...alpha,
    id: betaId,
    projectId: second,
    title: 'Beta review',
    status: 'idle',
  } as AgentSession
  act(() =>
    sessions.setState({ ids: [betaId, alphaId], byId: { [alphaId]: alpha, [betaId]: beta } }),
  )
  await userEvent.selectOptions(selection(), first)
  await userEvent.click(screen.getByRole('button', { name: 'Review activity' }))
  const summary = () => within(screen.getByRole('region', { name: 'Review activity' }))
  const filter = () =>
    summary().getByRole('combobox', { name: 'Filter review sessions' }) as HTMLSelectElement
  await userEvent.selectOptions(filter(), 'active')
  expect(summary().getByText('Session 11111111')).toBeTruthy()
  expect(summary().getByText('Working')).toBeTruthy()
  expect(summary().queryByText('Session 22222222')).toBeNull()
  expect(subscribe).not.toHaveBeenCalled()
  expect(dispatch).not.toHaveBeenCalled()

  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Session' }), alphaId)
  expect(filter().value).toBe('active')
  expect(subscribe).toHaveBeenCalledTimes(1)
  act(() =>
    events().delta({
      upsert: [
        {
          id: first,
          kind: 'assistant_text',
          text: 'Not copied to the activity summary',
          sessionId: alphaId,
          seq: 1,
          createdAt: '2026-12-09T10:00:01.000Z',
          parentToolCallItemId: null,
          turnId: null,
        },
      ],
      remove: [],
    }),
  )
  expect(summary().getByText('Review reply recorded')).toBeTruthy()
  expect(summary().queryByText('Not copied to the activity summary')).toBeNull()
  expect(screen.getByRole('log').textContent).toContain('Not copied to the activity summary')
  expect(
    summary().getByRole('heading', { name: 'Latest recorded events · Session 11111111' }),
  ).toBeTruthy()

  await userEvent.selectOptions(filter(), 'attention')
  expect(summary().getByText('No review sessions match this filter.')).toBeTruthy()
  expect(summary().queryByText('Session 11111111')).toBeNull()
  expect(summary().getByText('Review reply recorded')).toBeTruthy()

  const open = connection.getState()
  act(() => connection.setState({ status: 'connecting', attempt: 2 }, true))
  expect(summary().getByText('Activity is hidden while disconnected.')).toBeTruthy()
  expect(summary().queryByRole('combobox')).toBeNull()
  act(() => connection.setState({ ...open }, true))
  expect(filter().value).toBe('all')
  // The global project and session fixtures are both already ready. Old events
  // must wait for the transcript's own resume/snapshot/delta on this connection.
  expect(summary().getByText('Session 11111111')).toBeTruthy()
  expect(summary().queryByText('Review reply recorded')).toBeNull()
  expect(
    summary().getByText('Event history for the selected session is not ready or unavailable.'),
  ).toBeTruthy()
  expect(screen.getByRole('log').textContent).toContain('Not copied to the activity summary')
  act(() => events().resumed(1))
  expect(summary().getByText('Review reply recorded')).toBeTruthy()

  await userEvent.selectOptions(filter(), 'active')
  await userEvent.selectOptions(selection(), second)
  expect(filter().value).toBe('all')
  expect(summary().getByText('Session 22222222')).toBeTruthy()
  expect(summary().queryByText('Review reply recorded')).toBeNull()
  expect(summary().queryByText('Session 11111111')).toBeNull()
  act(() => connection.setState({ status: 'connecting', attempt: 2 }, true))
  expect(summary().getByText('Activity is hidden while disconnected.')).toBeTruthy()
  expect(summary().queryByText('Session 22222222')).toBeNull()
  expect(subscribe).toHaveBeenCalledTimes(1)
  expect(dispatch).not.toHaveBeenCalled()
})

test('finds an older active review beyond the default eight rows and resets a closed disclosure', async () => {
  const { dispatch, subscribe, sessions } = setup()
  const older = {
    id: '11111111-0000-4000-8000-111111111111',
    projectId: first,
    provider: 'openai-review',
    status: 'starting',
    lastActivityAt: '2026-12-09T10:00:00.000Z',
  } as AgentSession
  const rows = [
    older,
    ...Array.from({ length: 9 }, (_, i) => ({
      ...older,
      id: `3000000${i}-0000-4000-8000-111111111111`,
      status: 'idle' as const,
      lastActivityAt: new Date(Date.parse(older.lastActivityAt) + 1000 + i).toISOString(),
    })),
  ]
  act(() =>
    sessions.setState({
      ids: rows.map((row) => row.id),
      byId: Object.fromEntries(rows.map((row) => [row.id, row])),
    }),
  )
  const user = userEvent.setup()
  await user.selectOptions(selection(), first)
  const disclosure = screen.getByRole('button', { name: 'Review activity' })
  await user.click(disclosure)
  const region = within(screen.getByRole('region', { name: 'Review activity' }))
  const filter = () =>
    region.getByRole('combobox', { name: 'Filter review sessions' }) as HTMLSelectElement
  expect(region.getAllByRole('listitem')).toHaveLength(8)
  expect(region.queryByText('Session 11111111')).toBeNull()
  expect(region.getByText('Showing the 8 most recent matching sessions.')).toBeTruthy()

  await user.selectOptions(filter(), 'active')
  expect(region.getAllByRole('listitem')).toHaveLength(1)
  expect(region.getByText('Session 11111111')).toBeTruthy()
  expect(region.queryByText('Showing the 8 most recent matching sessions.')).toBeNull()
  await user.click(disclosure)
  expect(region.queryByRole('combobox')).toBeNull()
  await user.click(disclosure)
  expect(filter().value).toBe('all')
  expect(region.getAllByRole('listitem')).toHaveLength(8)
  expect(dispatch).not.toHaveBeenCalled()
  expect(subscribe).not.toHaveBeenCalled()
})

test('keeps unavailable and loading states distinct from project choice and known empty', async () => {
  const { projects } = setup()
  act(() => projects.setState({ status: 'loading' }))
  await userEvent.click(screen.getByRole('button', { name: 'Review activity' }))
  const region = within(screen.getByRole('region', { name: 'Review activity' }))
  expect(region.getByText('Loading…')).toBeTruthy()
  expect(region.queryByRole('combobox')).toBeNull()
  act(() => projects.setState({ status: 'error' }))
  expect(region.getByText('Activity could not be loaded.')).toBeTruthy()
  act(() => projects.setState({ status: 'ready' }))
  expect(region.getByText('Choose a project to see review activity.')).toBeTruthy()
  await userEvent.selectOptions(selection(), first)
  expect(region.getByText('No OpenAI Review sessions for this project.')).toBeTruthy()
  expect(region.queryByRole('combobox')).toBeNull()
})

test('Russian activity filter announces an empty status without English fallback', async () => {
  const { sessions } = setup(undefined, false, 'ru')
  const { activity, agent } = resources.ru.translation.panel
  const review = {
    id,
    projectId: first,
    provider: 'openai-review',
    status: 'idle',
    lastActivityAt: '2026-12-09T10:00:00.000Z',
  } as AgentSession
  act(() => sessions.setState({ ids: [id], byId: { [id]: review } }))
  const user = userEvent.setup()
  expect(activity.filter.noMatch).toMatch(/\p{Script=Cyrillic}/u)
  await user.selectOptions(screen.getByRole('combobox', { name: agent.project }), first)
  await user.click(screen.getByRole('button', { name: activity.title }))
  const region = within(screen.getByRole('region', { name: activity.title }))
  await user.selectOptions(
    region.getByRole('combobox', { name: activity.filter.label }),
    'attention',
  )
  expect(region.getByRole('option', { name: activity.filter.attention })).toBeTruthy()
  expect(region.getByText(activity.filter.noMatch)).toBeTruthy()
  expect(region.queryByText('No review sessions match this filter.')).toBeNull()
})

const usageTurn = '11111111-1111-4111-8111-111111111111'
const terminalUsage: AgentItem = {
  id: second,
  sessionId: id,
  turnId: usageTurn,
  seq: 2,
  kind: 'turn_end',
  createdAt: '2026-12-09T10:00:02.000Z',
  parentToolCallItemId: null,
  outcome: 'success',
  durationMs: null,
  usage: null,
  costUsd: null,
  error: null,
}
const idleUsageSession = {
  id,
  projectId: first,
  provider: 'openai-review',
  status: 'idle',
  activeTurnId: null,
  requested: { permissionMode: 'read-only', model: null, effort: null },
  queue: { count: 0, paused: false },
  nextSeq: 3,
  lastActivityAt: terminalUsage.createdAt,
} as AgentSession

async function openUsage(h: ReturnType<typeof setup>, language: 'en' | 'ru' = 'en') {
  const { activity, agent } = resources[language].translation.panel
  act(() => h.sessions.setState({ ids: [id], byId: { [id]: idleUsageSession } }))
  const user = userEvent.setup()
  await user.selectOptions(screen.getByRole('combobox', { name: agent.project }), first)
  await user.selectOptions(screen.getByRole('combobox', { name: agent.session }), id)
  act(() => h.events().delta({ upsert: [terminalUsage], remove: [] }))
  const disclosure = screen.getByRole('button', { name: activity.title })
  expect(h.usageCall).not.toHaveBeenCalled()
  await user.click(disclosure)
  expect(h.usageCall).not.toHaveBeenCalled()
  return disclosure
}

const usageButton = () => screen.getByRole('button', { name: 'Show measured tokens' })

test('explicitly reads one exact scoped review and displays real zero without cost', async () => {
  const h = setup()
  const reply = Promise.withResolvers<ReviewTokenUsage>()
  h.usageCall.mockReturnValueOnce(reply.promise)
  const disclosure = await openUsage(h)
  act(() => usageButton().focus())
  fireEvent.click(usageButton())
  fireEvent.click(usageButton())
  expect(document.activeElement).toBe(usageButton())
  expect(usageButton().getAttribute('aria-disabled')).toBe('true')
  expect(h.usageCall).toHaveBeenCalledExactlyOnceWith(getReviewTokenUsage, {
    projectId: first,
    sessionId: id,
    turnId: usageTurn,
  })
  expect(screen.getByText('Checking token usage…')).toBeTruthy()
  await act(async () =>
    reply.resolve({ kind: 'reported', inputTokens: 0, outputTokens: 7, validForMs: 60_000 }),
  )
  expect(screen.getByText('Tokens: 0 in · 7 out')).toBeTruthy()
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(h.subscribe).toHaveBeenCalledTimes(1)

  await userEvent.click(disclosure)
  expect(screen.queryByText('Tokens: 0 in · 7 out')).toBeNull()
  await userEvent.click(disclosure)
  expect(usageButton()).toBeTruthy()
  expect(screen.queryByText('Tokens: 0 in · 7 out')).toBeNull()
  expect(h.usageCall).toHaveBeenCalledTimes(1)
})

test('drops late usage on a new connection and never re-queries before or after resume', async () => {
  const h = setup()
  const old = Promise.withResolvers<ReviewTokenUsage>()
  h.usageCall.mockReturnValueOnce(old.promise)
  await openUsage(h)
  fireEvent.click(usageButton())
  const open = h.connection.getState()
  act(() => h.connection.setState({ status: 'connecting', attempt: 2 }, true))
  act(() => h.connection.setState({ ...open }, true))
  expect(screen.queryByRole('button', { name: 'Show measured tokens' })).toBeNull()
  await act(async () =>
    old.resolve({ kind: 'reported', inputTokens: 91, outputTokens: 92, validForMs: 60_000 }),
  )
  act(() => h.events().resumed(2))
  expect(usageButton()).toBeTruthy()
  expect(screen.queryByText('Tokens: 91 in · 92 out')).toBeNull()
  expect(h.usageCall).toHaveBeenCalledTimes(1)
  if (open.status !== 'open') throw Error('Expected fixture connection to be open')
  act(() =>
    h.connection.setState({ ...open, session: { ...open.session, scopes: ['write'] } }, true),
  )
  expect(screen.queryByRole('button', { name: 'Show measured tokens' })).toBeNull()
})

test('rejects an older successful turn while the selected session and transcript catch up', async () => {
  const h = setup()
  await openUsage(h)
  h.usageCall.mockResolvedValueOnce({
    kind: 'reported',
    inputTokens: 1,
    outputTokens: 2,
    validForMs: 60_000,
  })
  await act(async () => fireEvent.click(usageButton()))
  expect(screen.getByText('Tokens: 1 in · 2 out')).toBeTruthy()
  act(() =>
    h.sessions.setState({
      byId: { [id]: { ...idleUsageSession, nextSeq: 4 } },
    }),
  )
  expect(screen.queryByText('Tokens: 1 in · 2 out')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Show measured tokens' })).toBeNull()
  const failed = { ...terminalUsage, id: first, seq: 3, outcome: 'failed' as const }
  act(() => h.events().delta({ upsert: [failed], remove: [] }))
  expect(screen.queryByRole('button', { name: 'Show measured tokens' })).toBeNull()
  expect(h.usageCall).toHaveBeenCalledTimes(1)
})

test('expires a displayed value and treats an already-expired late reply as unavailable', async () => {
  const h = setup()
  await openUsage(h)
  vi.useFakeTimers()
  try {
    const firstReply = Promise.withResolvers<ReviewTokenUsage>()
    h.usageCall.mockReturnValueOnce(firstReply.promise)
    fireEvent.click(usageButton())
    await act(async () =>
      firstReply.resolve({ kind: 'reported', inputTokens: 3, outputTokens: 4, validForMs: 100 }),
    )
    expect(screen.getByText('Tokens: 3 in · 4 out')).toBeTruthy()
    act(() => vi.advanceTimersByTime(101))
    expect(screen.queryByText('Tokens: 3 in · 4 out')).toBeNull()
    expect(screen.getByText('Token usage unavailable.')).toBeTruthy()

    const late = Promise.withResolvers<ReviewTokenUsage>()
    h.usageCall.mockReturnValueOnce(late.promise)
    fireEvent.click(usageButton())
    act(() => vi.advanceTimersByTime(101))
    await act(async () =>
      late.resolve({ kind: 'reported', inputTokens: 5, outputTokens: 6, validForMs: 100 }),
    )
    expect(screen.queryByText('Tokens: 5 in · 6 out')).toBeNull()
    expect(screen.getByText('Token usage unavailable.')).toBeTruthy()
    expect(h.usageCall).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})

test('localizes a missing or rejected read without exposing RPC diagnostic text', async () => {
  const h = setup(undefined, false, 'ru')
  await openUsage(h, 'ru')
  const { tokenUsage } = resources.ru.translation.panel.activity
  expect(tokenUsage.unavailable).toMatch(/\p{Script=Cyrillic}/u)
  const show = () => screen.getByRole('button', { name: tokenUsage.show })
  await act(async () => fireEvent.click(show()))
  expect(screen.getByText(tokenUsage.unavailable)).toBeTruthy()
  h.usageCall.mockRejectedValueOnce(new Error('private test diagnostics'))
  await act(async () => fireEvent.click(show()))
  expect(screen.getByText(tokenUsage.unavailable)).toBeTruthy()
  expect(screen.queryByText('private test diagnostics')).toBeNull()
  expect(screen.queryByText('Token usage unavailable.')).toBeNull()
})

test('a refreshed authoritative session row hides old counts even with unchanged turn and sequence', async () => {
  const h = setup()
  await openUsage(h)
  h.usageCall.mockResolvedValueOnce({
    kind: 'reported',
    inputTokens: 8,
    outputTokens: 9,
    validForMs: 60_000,
  })
  await act(async () => fireEvent.click(usageButton()))
  expect(screen.getByText('Tokens: 8 in · 9 out')).toBeTruthy()
  const late = Promise.withResolvers<ReviewTokenUsage>()
  h.usageCall.mockReturnValueOnce(late.promise)
  fireEvent.click(usageButton())
  act(() => h.sessions.setState({ byId: { [id]: { ...idleUsageSession } } }))
  await act(async () =>
    late.resolve({ kind: 'reported', inputTokens: 81, outputTokens: 91, validForMs: 60_000 }),
  )
  expect(screen.queryByText('Tokens: 81 in · 91 out')).toBeNull()
  expect(screen.queryByText('Tokens: 8 in · 9 out')).toBeNull()
  expect(usageButton().getAttribute('aria-disabled')).toBe('false')
  await act(async () => fireEvent.click(usageButton()))
  expect(h.usageCall).toHaveBeenCalledTimes(3)
  expect(screen.getByText('Token usage unavailable.')).toBeTruthy()
})

test('project inspection revocation immediately hides visible usage and the read control', async () => {
  const h = setup()
  await openUsage(h)
  h.usageCall.mockResolvedValueOnce({
    kind: 'reported',
    inputTokens: 8,
    outputTokens: 9,
    validForMs: 60_000,
  })
  await act(async () => fireEvent.click(usageButton()))
  expect(screen.getByText('Tokens: 8 in · 9 out')).toBeTruthy()
  const { byId } = h.projects.getState()
  act(() =>
    h.projects.setState({
      byId: {
        ...byId,
        [first]: {
          ...byId[first]!,
          inspection: { status: 'pending', isGitRepo: false, inspectedAt: null },
        },
      },
    }),
  )
  expect(screen.queryByText('Tokens: 8 in · 9 out')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Show measured tokens' })).toBeNull()
  expect(h.usageCall).toHaveBeenCalledTimes(1)
})

test('shows read-only project counts after opting into the shared overview', async () => {
  const h = setup()
  const alpha = {
    ...idleUsageSession,
    id: first,
    status: 'running',
    title: 'Do not copy review title',
    preview: 'Do not copy review preview',
  } as AgentSession
  const beta: AgentSession = { ...alpha, id: second, projectId: second, status: 'awaiting_human' }
  const removed = { ...alpha, id: usageTurn, projectId: usageTurn }
  const rows = [alpha, beta, removed]
  const link = h.connection.getState()
  if (link.status !== 'open') throw new Error('Expected fixture connection to be open')
  act(() => {
    h.connection.setState({ ...link, session: { ...link.session, scopes: ['read'] } }, true)
    h.sessions.setState({
      ids: rows.map((row) => row.id),
      byId: Object.fromEntries(rows.map((row) => [row.id, row])),
    })
  })
  const user = userEvent.setup()
  const activity = screen.getByRole('button', { name: 'Review activity' })
  await user.click(activity)
  const toggle = () => screen.getByRole('button', { name: 'Across projects' })
  const overviewName = 'Review sessions across projects'
  const overview = () => within(screen.getByRole('region', { name: overviewName }))
  expect(toggle().getAttribute('aria-pressed')).toBe('false')
  expect(screen.queryByRole('region', { name: overviewName })).toBeNull()
  toggle().focus()
  await user.keyboard('{Enter}')
  expect(document.activeElement).toBe(toggle())
  expect(toggle().getAttribute('aria-pressed')).toBe('true')
  expect(overview().getByText('Alpha')).toBeTruthy()
  expect(overview().getByText('Beta')).toBeTruthy()
  expect(overview().getAllByRole('listitem')).toHaveLength(2)
  const contents = screen.getByRole('region', { name: overviewName }).textContent ?? ''
  for (const privateValue of [first, 'Do not copy', 'C:', 'Session 00000000']) {
    expect(contents).not.toContain(privateValue)
  }
  await user.selectOptions(
    overview().getByRole('combobox', { name: 'Filter projects by review status' }),
    'attention',
  )
  expect(overview().queryByText('Alpha')).toBeNull()
  expect(overview().getByText('Beta')).toBeTruthy()
  const { byId } = h.projects.getState()
  act(() => h.projects.setState({ ids: [first], byId: { [first]: byId[first]! } }))
  expect(overview().queryByText('Beta')).toBeNull()
  await user.selectOptions(
    overview().getByRole('combobox', { name: 'Filter projects by review status' }),
    'idle',
  )
  expect(overview().getByText('No projects have reviews in this status.')).toBeTruthy()
  await user.click(activity)
  await user.click(activity)
  expect(toggle().getAttribute('aria-pressed')).toBe('false')
  expect(screen.queryByRole('region', { name: overviewName })).toBeNull()
  expect(h.usageCall).not.toHaveBeenCalled()
  expect(h.subscribe).not.toHaveBeenCalled()
  expect(h.dispatch).not.toHaveBeenCalled()
})

function overviewFixture(location?: PanelWindowLocation) {
  const h = setup(undefined, false, 'en', null, location)
  const a = activityRow('11111111-0000-4000-8000-111111111111', first)
  const b = activityRow('22222222-0000-4000-8000-222222222222', second)
  act(() => h.sessions.setState({ ids: [a.id, b.id], byId: { [a.id]: a, [b.id]: b } }))
  return {
    ...h,
    a,
    b,
    user: userEvent.setup(),
    toggle: () => screen.getByRole('button', { name: 'Across projects' }),
    inspect: (name: string) => screen.getByRole('button', { name: 'Inspect reviews: ' + name }),
    activity: () => screen.getByRole('button', { name: 'Review activity' }),
    picker: () => screen.getByRole('combobox', { name: 'Session' }) as HTMLSelectElement,
    open: (prefix: string) =>
      screen.getByRole('button', { name: new RegExp('Open review session: Session ' + prefix) }),
  }
}

test('inspect selects a project locally without opening any session or requesting pair history', async () => {
  const h = overviewFixture()
  await waitFor(() => expect(h.call).toHaveBeenCalledTimes(1))
  await h.user.selectOptions(selection(), first)
  fireEvent.change(task(), { target: { value: 'Alpha new draft' } })
  await h.user.click(h.activity())
  await h.user.click(h.open('11111111'))
  fireEvent.change(task(), { target: { value: 'Alpha session draft' } })
  expect(h.subscribe).toHaveBeenCalledTimes(1)
  await h.user.click(h.toggle())
  h.inspect('Beta').focus()
  await h.user.keyboard('{Enter}')
  expect((selection() as HTMLSelectElement).value).toBe(second)
  expect(document.activeElement).toBe(selection())
  expect(h.activity().getAttribute('aria-expanded')).toBe('true')
  expect(h.toggle().getAttribute('aria-pressed')).toBe('false')
  expect(h.picker().value).toBe('')
  expect(h.subscribe).toHaveBeenCalledTimes(1)
  expect(h.historyCall).not.toHaveBeenCalled()
  expect(h.open('22222222')).toBeTruthy()
  expect(screen.queryByText('Session 11111111')).toBeNull()
  fireEvent.change(task(), { target: { value: 'Beta new draft' } })
  await h.user.click(h.toggle())
  await h.user.click(h.inspect('Alpha'))
  expect(task().value).toBe('Alpha new draft')
  await h.user.click(h.open('11111111'))
  expect(task().value).toBe('Alpha session draft')
  await h.user.click(h.toggle())
  await h.user.click(h.inspect('Beta'))
  expect(task().value).toBe('Beta new draft')
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(h.startBatch).not.toHaveBeenCalled()
  expect(h.historyCall).not.toHaveBeenCalled()
  expect(h.usageCall).not.toHaveBeenCalled()
  expect(h.call).toHaveBeenCalledTimes(1)
})

test('duplicate names use exact project ids; remove-and-restore before paint retires the rendered row', async () => {
  const h = overviewFixture()
  const link = h.connection.getState()
  if (link.status !== 'open') throw Error('Expected connected fixture')
  act(() =>
    h.connection.setState({ ...link, session: { ...link.session, scopes: ['read'] } }, true),
  )
  const rows = h.projects.getState()
  act(() =>
    h.projects.setState({
      byId: { [first]: rows.byId[first]!, [second]: { ...rows.byId[second]!, name: 'Alpha' } },
    }),
  )
  await h.user.click(h.activity())
  await h.user.click(h.toggle())
  const stale = h.inspect('Alpha (2 of 2)')
  const snapshot = h.projects.getState()
  act(() => {
    h.projects.setState(
      { ...snapshot, ids: [first], byId: { [first]: snapshot.byId[first]! } },
      true,
    )
    h.projects.setState(snapshot, true)
    expect(stale.isConnected).toBe(true)
    stale.click()
  })
  expect((selection() as HTMLSelectElement).value).toBe('')
  expect(h.toggle().getAttribute('aria-pressed')).toBe('true')
  await h.user.click(h.inspect('Alpha (2 of 2)'))
  expect((selection() as HTMLSelectElement).value).toBe(second)
  expect(h.historyCall).not.toHaveBeenCalled()
  expect(h.subscribe).not.toHaveBeenCalled()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('overview navigation retires a row on connection or dock round trips in the same React batch', async () => {
  let outside = false
  const listeners = new Set<(value: boolean) => void>()
  const h = overviewFixture({
    isPoppedOut: () => outside,
    onChange(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  })
  function move(value: boolean) {
    outside = value
    for (const listener of listeners) listener(value)
  }
  await h.user.click(h.activity())
  await h.user.click(h.toggle())
  let stale = h.inspect('Beta')
  const link = h.connection.getState()
  act(() => {
    h.connection.setState({ status: 'reconnecting', attempt: 1, retryAt: 0, reason: 'test' }, true)
    h.connection.setState(link, true)
    stale.click()
  })
  expect((selection() as HTMLSelectElement).value).toBe('')
  expect(h.toggle().getAttribute('aria-pressed')).toBe('false')
  await h.user.click(h.toggle())
  stale = h.inspect('Beta')
  act(() => {
    move(true)
    move(false)
    stale.click()
  })
  expect((selection() as HTMLSelectElement).value).toBe('')
  expect(h.toggle().getAttribute('aria-pressed')).toBe('false')
  act(() => move(true))
  expect(screen.queryByRole('button', { name: 'Across projects' })).toBeNull()
  expect(h.subscribe).not.toHaveBeenCalled()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test.each(['existing', 'new'] as const)(
  'an unconfirmed %s review keeps only the original composer warning through project navigation',
  async (kind) => {
    const h = overviewFixture()
    await h.user.selectOptions(selection(), first)
    await h.user.click(h.activity())
    if (kind === 'existing') await h.user.click(h.open('11111111'))
    const text = 'Unconfirmed original draft'
    await h.user.type(task(), text)
    const pending = Promise.withResolvers<never>()
    h.dispatch.mockImplementationOnce(() => pending.promise)
    await h.user.click(send())
    await act(async () => pending.reject(new RpcCallError('timeout', 'Synthetic timeout')))
    const warning = resources.en.translation.panel.agent.uncertain
    expect(await screen.findByText(warning)).toBeTruthy()
    expect(task().value).toBe(text)

    await h.user.click(h.toggle())
    await h.user.click(h.inspect('Beta'))
    expect(h.picker().value).toBe('')
    expect(task().value).toBe('')
    expect(screen.queryByText(warning)).toBeNull()
    await h.user.click(h.open('22222222'))
    expect(task().value).toBe('')
    expect(screen.queryByText(warning)).toBeNull()
    await h.user.click(h.toggle())
    await h.user.click(h.inspect('Alpha'))
    expect(h.picker().value).toBe('')
    if (kind === 'existing') {
      expect(task().value).toBe('')
      expect(screen.queryByText(warning)).toBeNull()
      await h.user.click(h.open('11111111'))
    } else {
      expect(task().value).toBe(text)
      expect(screen.getByText(warning)).toBeTruthy()
      await h.user.click(h.open('11111111'))
      expect(screen.queryByText(warning)).toBeNull()
      expect(task().value).toBe('')
      await h.user.selectOptions(h.picker(), '')
    }
    expect(screen.getByText(warning)).toBeTruthy()
    expect(task().value).toBe(text)

    // The ordinary project selector uses the same transition; it cannot erase the warning either.
    await h.user.selectOptions(selection(), second)
    expect(screen.queryByText(warning)).toBeNull()
    await h.user.selectOptions(selection(), first)
    if (kind === 'existing') await h.user.click(h.open('11111111'))
    expect(screen.getByText(warning)).toBeTruthy()
    expect(task().value).toBe(text)
    expect(h.dispatch).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        name: kind === 'existing' ? 'agent.message.send' : 'agent.session.create',
      }),
      kind === 'existing'
        ? expect.objectContaining({ sessionId: h.a.id, text })
        : expect.objectContaining({ projectId: first }),
    )
    expect(h.startBatch).not.toHaveBeenCalled()
    expect(h.historyCall).not.toHaveBeenCalled()
  },
)

test('an uncertainty marker follows durable registration and session identity, not a replacement row', async () => {
  const h = overviewFixture()
  await h.user.selectOptions(selection(), first)
  await h.user.click(h.activity())
  await h.user.click(h.open('11111111'))
  await h.user.type(task(), 'original fixture draft')
  h.dispatch.mockRejectedValueOnce(new RpcCallError('timeout', 'Synthetic timeout'))
  await h.user.click(send())
  const warning = resources.en.translation.panel.agent.uncertain
  expect(await screen.findByText(warning)).toBeTruthy()
  await h.user.selectOptions(selection(), second)
  const originalProjects = h.projects.getState()
  act(() => {
    h.projects.setState(
      { ...originalProjects, ids: [second], byId: { [second]: originalProjects.byId[second]! } },
      true,
    )
    h.projects.setState(originalProjects, true)
  })
  const originalSessions = h.sessions.getState()
  act(() => {
    h.sessions.setState({ ...originalSessions, status: 'stale' }, true)
    h.sessions.setState(originalSessions, true)
  })
  await h.user.selectOptions(selection(), first)
  await h.user.click(h.open('11111111'))
  expect(screen.getByText(warning)).toBeTruthy()
  await h.user.selectOptions(selection(), second)
  // Same UUID but a different creation stamp is not the original durable identity.
  act(() =>
    h.sessions.setState({
      seq: originalSessions.seq + 1,
      byId: {
        ...originalSessions.byId,
        [h.a.id]: { ...h.a, createdAt: '2026-12-10T10:00:00.000Z' },
      },
    }),
  )
  await h.user.selectOptions(selection(), first)
  await h.user.click(h.open('11111111'))
  expect(screen.queryByText(warning)).toBeNull()
  expect(h.dispatch).toHaveBeenCalledTimes(1)
})

test('retry uncertainty with no draft survives an optimistic removal and unrelated authoritative delta', async () => {
  const h = overviewFixture()
  await h.user.selectOptions(selection(), first)
  await h.user.click(h.activity())
  await h.user.click(h.open('11111111'))
  const failed: AgentItem = {
    id,
    kind: 'turn_end',
    sessionId: h.a.id,
    seq: 1,
    createdAt: NOW,
    parentToolCallItemId: null,
    turnId: usageTurn,
    outcome: 'failed',
    durationMs: null,
    usage: null,
    costUsd: null,
    error: { code: 'agent_failed', message: 'Agent turn failed.' },
  }
  act(() => h.events().delta({ upsert: [failed], remove: [] }))
  const retry = () => screen.getByRole('button', { name: 'Retry failed task' }) as HTMLButtonElement
  expect(retry().disabled).toBe(false)
  expect(task().value).toBe('')
  h.dispatch.mockRejectedValueOnce(new RpcCallError('timeout', 'Synthetic timeout'))
  await h.user.click(retry())
  const warning = resources.en.translation.panel.agent.uncertain
  expect(await screen.findByText(warning)).toBeTruthy()
  expect(task().value).toBe('')
  expect(retry().disabled).toBe(true)
  await h.user.click(h.toggle())
  await h.user.click(h.inspect('Beta'))
  expect(screen.queryByText(warning)).toBeNull()

  // ProjectRow's optimistic removal layer remains applied to every unrelated delta.
  const projects = h.projects.getState()
  const missingProject = { ...projects, ids: [second], byId: { [second]: projects.byId[second]! } }
  act(() => h.projects.setState(missingProject, true))
  const changedBeta = { ...projects.byId[second]!, updatedAt: '2026-12-10T10:00:00.000Z' }
  act(() =>
    h.projects.setState(
      { ...missingProject, seq: projects.seq + 1, byId: { [second]: changedBeta } },
      true,
    ),
  )
  act(() =>
    h.projects.setState(
      { ...projects, seq: projects.seq + 1, byId: { ...projects.byId, [second]: changedBeta } },
      true,
    ),
  )
  // A missing session can be transient for the same reason; no proof of permanent deletion.
  const sessions = h.sessions.getState()
  const missingSession = { ...sessions, ids: [h.b.id], byId: { [h.b.id]: h.b } }
  act(() => h.sessions.setState(missingSession, true))
  const changedSession = { ...h.b, updatedAt: '2026-12-10T10:00:00.000Z' }
  act(() =>
    h.sessions.setState(
      { ...missingSession, seq: sessions.seq + 1, byId: { [h.b.id]: changedSession } },
      true,
    ),
  )
  act(() =>
    h.sessions.setState(
      { ...sessions, seq: sessions.seq + 1, byId: { ...sessions.byId, [h.b.id]: changedSession } },
      true,
    ),
  )

  await h.user.click(h.toggle())
  await h.user.click(h.inspect('Alpha'))
  expect(screen.queryByText(warning)).toBeNull()
  await h.user.click(h.open('11111111'))
  expect(screen.getByText(warning)).toBeTruthy()
  expect(task().value).toBe('')
  act(() => h.events().delta({ upsert: [failed], remove: [] }))
  expect(retry().disabled).toBe(true)
  await h.user.click(retry())
  expect(h.dispatch).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ name: 'agent.turn.retry' }),
    { sessionId: h.a.id, turnId: usageTurn },
  )
})

test('an empty New Review still warns after an uncertain creation and registration rollback', async () => {
  const h = overviewFixture()
  await h.user.selectOptions(selection(), first)
  await h.user.click(h.activity())
  await h.user.type(task(), 'fixture')
  h.dispatch.mockRejectedValueOnce(new RpcCallError('timeout', 'Synthetic timeout'))
  await h.user.click(send())
  const warning = resources.en.translation.panel.agent.uncertain
  expect(await screen.findByText(warning)).toBeTruthy()
  await h.user.clear(task())
  expect(task().value).toBe('')
  await h.user.click(h.toggle())
  await h.user.click(h.inspect('Beta'))
  const projects = h.projects.getState()
  const missing = { ...projects, ids: [second], byId: { [second]: projects.byId[second]! } }
  act(() => h.projects.setState(missing, true))
  const changed = { ...projects.byId[second]!, updatedAt: '2026-12-10T10:00:00.000Z' }
  act(() =>
    h.projects.setState({ ...missing, seq: projects.seq + 1, byId: { [second]: changed } }, true),
  )
  act(() =>
    h.projects.setState(
      { ...projects, seq: projects.seq + 1, byId: { ...projects.byId, [second]: changed } },
      true,
    ),
  )
  await h.user.click(h.toggle())
  await h.user.click(h.inspect('Alpha'))
  expect(h.picker().value).toBe('')
  expect(task().value).toBe('')
  expect(screen.getByText(warning)).toBeTruthy()
  expect(h.dispatch).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ name: 'agent.session.create' }),
    expect.objectContaining({ projectId: first }),
  )
})

test('an in-flight single-review send blocks overview navigation without a duplicate action', async () => {
  const h = overviewFixture()
  await h.user.selectOptions(selection(), first)
  await h.user.click(h.activity())
  await h.user.click(h.open('11111111'))
  await h.user.type(task(), 'first only')
  const reply = Promise.withResolvers<{ position: number }>()
  h.dispatch.mockImplementationOnce(() => reply.promise)
  const toggle = h.toggle()
  act(() => {
    fireEvent.submit(task().form!)
    toggle.click()
  })
  expect(h.toggle().getAttribute('aria-pressed')).toBe('false')
  expect(h.toggle().getAttribute('aria-disabled')).toBe('true')
  expect(h.picker().value).toBe(h.a.id)
  await act(async () => reply.reject(new RpcCallError('rejected', 'Fixture refusal')))
  expect(task().value).toBe('first only')
  await h.user.click(h.toggle())
  await h.user.click(h.inspect('Beta'))
  expect((selection() as HTMLSelectElement).value).toBe(second)
  expect(h.dispatch).toHaveBeenCalledTimes(1)
  expect(h.historyCall).not.toHaveBeenCalled()
  expect(h.subscribe).toHaveBeenCalledTimes(1)
})

test('entering the overview cannot discard a paired draft or in-flight submission', async () => {
  const h = overviewFixture()
  await h.user.selectOptions(selection(), first)
  await h.user.click(h.activity())
  await h.user.click(screen.getByRole('button', { name: 'Parallel text review' }))
  const a = await screen.findByRole('textbox', { name: 'Review 1' })
  const b = screen.getByRole('textbox', { name: 'Review 2' })
  const toggle = h.toggle()
  act(() => {
    fireEvent.change(a, { target: { value: 'first draft' } })
    toggle.click()
  })
  expect(h.toggle().getAttribute('aria-pressed')).toBe('false')
  expect(h.toggle().getAttribute('aria-disabled')).toBe('true')
  await h.user.type(b, 'second draft')
  const consent = screen.getByRole('checkbox')
  await h.user.click(consent)
  const pending = Promise.withResolvers<never>()
  h.startBatch.mockImplementationOnce(() => pending.promise)
  await h.user.click(screen.getByRole('button', { name: 'Send two text reviews' }))
  fireEvent.click(h.toggle())
  expect(h.toggle().getAttribute('aria-pressed')).toBe('false')
  await act(async () => pending.reject(new RpcCallError('rejected', 'Synthetic refusal')))
  expect(await screen.findByRole('textbox', { name: 'Review 1' })).toHaveProperty(
    'value',
    'first draft',
  )
  expect(screen.getByRole('textbox', { name: 'Review 2' })).toHaveProperty('value', 'second draft')
  expect(screen.getByRole('checkbox')).toHaveProperty('checked', true)
  fireEvent.click(h.toggle())
  expect(h.toggle().getAttribute('aria-pressed')).toBe('false')
  await h.user.clear(screen.getByRole('textbox', { name: 'Review 1' }))
  await h.user.clear(screen.getByRole('textbox', { name: 'Review 2' }))
  await h.user.click(screen.getByRole('checkbox'))
  await h.user.click(h.toggle())
  expect(h.inspect('Beta')).toBeTruthy()
  expect(h.startBatch).toHaveBeenCalledTimes(1)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('clears the shared overview on reconnect and keeps read scope mandatory', async () => {
  const h = setup()
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Review activity' }))
  const button = { name: 'Across projects' }
  await user.click(screen.getByRole('button', button))
  expect(screen.getByText('No registered project has OpenAI Review sessions.')).toBeTruthy()
  const link = h.connection.getState()
  if (link.status !== 'open') throw new Error('Expected fixture connection to be open')
  act(() => {
    h.connection.setState({ status: 'reconnecting', attempt: 1, retryAt: 0, reason: 'test' }, true)
    h.sessions.setState({ status: 'stale' })
  })
  expect(screen.queryByRole('button', button)).toBeNull()
  expect(screen.queryByText('No registered project has OpenAI Review sessions.')).toBeNull()
  act(() => h.connection.setState({ ...link, session: { ...link.session, id: 'new' } }, true))
  expect(screen.queryByRole('button', button)).toBeNull()
  act(() => h.sessions.setState({ status: 'ready' }))
  expect(screen.getByRole('button', button).getAttribute('aria-pressed')).toBe('false')
  await user.click(screen.getByRole('button', button))
  act(() =>
    h.connection.setState({ ...link, session: { ...link.session, scopes: ['write'] } }, true),
  )
  expect(screen.queryByRole('button', button)).toBeNull()
  expect(screen.queryByText('No registered project has OpenAI Review sessions.')).toBeNull()
  expect(screen.getByText('Activity could not be loaded.')).toBeTruthy()
  expect(h.usageCall).not.toHaveBeenCalled()
  expect(h.subscribe).not.toHaveBeenCalled()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('keeps cross-project activity out of project workbenches in Russian', async () => {
  setup(undefined, false, 'ru', first)
  const { activity } = resources.ru.translation.panel
  expect(activity.overview.toggle).toMatch(/\p{Script=Cyrillic}/u)
  await userEvent.click(screen.getByRole('button', { name: activity.title }))
  expect(screen.getByText(activity.noSessions)).toBeTruthy()
  expect(screen.queryByRole('button', { name: activity.overview.toggle })).toBeNull()
  expect(screen.queryByRole('region', { name: activity.overview.title })).toBeNull()
})

const activityRow = (key: string, owner: string) =>
  AgentSession.parse({
    id: key,
    projectId: owner,
    provider: 'openai-review',
    status: 'idle',
    title: key,
    preview: null,
    accountId: null,
    cwd: '/fixture/review',
    capabilities: {
      transcript: 'structured',
      resume: false,
      fork: false,
      rollback: false,
      steer: null,
      interrupt: false,
      approvals: false,
      questions: false,
      planMode: false,
      images: false,
      subagents: false,
      usage: null,
      rateLimitSignals: false,
      modelSwitch: false,
      effortSwitch: false,
      permissionModes: [{ id: 'read-only', risk: 'supervised' }],
    },
    requested: { permissionMode: 'read-only', model: null, effort: null },
    applied: null,
    providerSessionId: null,
    activeTurnId: null,
    activeTurnStartedAt: null,
    stalled: null,
    queue: { count: 0, paused: false },
    pendingRequests: 0,
    nextSeq: 0,
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: null,
      turns: 0,
    },
    lastError: null,
    createdAt: NOW,
    updatedAt: NOW,
    lastActivityAt: NOW,
  } satisfies AgentSession)

test('activity opens the actual scoped session by keyboard, retaining each unsent draft without dispatch or token reads', async () => {
  const { sessions, projects, dispatch, subscribe, usageCall } = setup(
    undefined,
    false,
    'en',
    first,
  )
  const a = activityRow('11111111-0000-4000-8000-111111111111', first)
  const b = activityRow('22222222-0000-4000-8000-222222222222', first)
  const other = activityRow('33333333-0000-4000-8000-333333333333', second)
  act(() =>
    sessions.setState({
      ids: [a.id, b.id, other.id],
      byId: { [a.id]: a, [b.id]: b, [other.id]: other },
    }),
  )
  const user = userEvent.setup()
  const selector = () => screen.getByRole('combobox', { name: 'Session' }) as HTMLSelectElement
  await user.click(screen.getByRole('button', { name: 'Review activity' }))
  const open = (prefix: string) =>
    screen.getByRole('button', { name: new RegExp('Open review session: Session ' + prefix) })
  expect(screen.queryByText('Session 33333333')).toBeNull()
  expect(subscribe).not.toHaveBeenCalled()
  await user.type(task(), 'A new review draft')
  open('11111111').focus()
  await user.keyboard('{Enter}')
  expect(selector().value).toBe(a.id)
  expect(document.activeElement).toBe(selector())
  expect(task().value).toBe('')
  await user.type(task(), 'First session draft')
  await user.click(open('22222222'))
  expect(selector().value).toBe(b.id)
  await user.type(task(), 'Second session draft')
  await user.click(open('11111111'))
  expect(task().value).toBe('First session draft')
  await user.selectOptions(selector(), '')
  expect(task().value).toBe('A new review draft')
  // A row can receive an event before React has painted a collection's synchronous change.
  const stale = open('22222222')
  act(() => {
    sessions.setState({
      byId: { [a.id]: a, [b.id]: { ...b, projectId: second }, [other.id]: other },
    })
    stale.click()
  })
  expect(selector().value).toBe('')
  const unregistered = open('11111111')
  act(() => {
    projects.setState({ status: 'stale' })
    unregistered.click()
  })
  expect(selector().value).toBe('')
  expect(subscribe.mock.calls.map(([, params]) => params)).toEqual([
    { sessionId: a.id },
    { sessionId: b.id },
    { sessionId: a.id },
  ])
  expect(dispatch).not.toHaveBeenCalled()
  expect(usageCall).not.toHaveBeenCalled()
})

const activityA = '11111111-0000-4000-8000-111111111111'
const activityB = '22222222-0000-4000-8000-222222222222'

function activityNavigation(host?: PanelWindowLocation) {
  const h = setup(undefined, false, 'en', first, host)
  act(() =>
    h.sessions.setState({
      ids: [activityA, activityB],
      byId: {
        [activityA]: activityRow(activityA, first),
        [activityB]: activityRow(activityB, first),
      },
    }),
  )
  return {
    ...h,
    user: userEvent.setup(),
    picker: () => screen.getByRole('combobox', { name: 'Session' }) as HTMLSelectElement,
    row: (key: string) =>
      screen.getByRole('button', {
        name: new RegExp('Open review session: Session ' + key.slice(0, 8)),
      }),
  }
}

function dockedLocation(): PanelWindowLocation {
  const listeners = new Set<(outside: boolean) => void>()
  return {
    isPoppedOut: () => false,
    onChange(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}

test.each([false, true])(
  'activity links preserve both parallel drafts and consent before switching (transcript open: %s)',
  async (selected) => {
    const h = activityNavigation(dockedLocation())
    if (selected) await h.user.selectOptions(h.picker(), activityA)
    await h.user.click(screen.getByRole('button', { name: 'Review activity' }))
    await h.user.click(screen.getByRole('button', { name: 'Parallel text review' }))
    const left = (await screen.findByRole('textbox', { name: 'Review 1' })) as HTMLTextAreaElement
    const right = screen.getByRole('textbox', { name: 'Review 2' }) as HTMLTextAreaElement
    const consent = screen.getByRole('checkbox') as HTMLInputElement
    await h.user.type(left, 'First unsent review')
    await h.user.type(right, 'Second unsent review')
    await h.user.click(consent)
    const link = h.row(activityB)
    const hint = screen.getByText(resources.en.translation.panel.activity.batchDraftHold)
    expect(hint.getAttribute('role')).toBe('status')
    expect(link.getAttribute('aria-describedby')).toBe(hint.id)
    expect(link.getAttribute('aria-disabled')).toBe('true')
    await h.user.click(link)
    link.focus()
    await h.user.keyboard('{Enter}')
    expect(document.activeElement).toBe(link)
    expect(h.picker().value).toBe(selected ? activityA : '')
    expect(left.isConnected && right.isConnected).toBe(true)
    expect(left.value).toBe('First unsent review')
    expect(right.value).toBe('Second unsent review')
    expect(consent.checked).toBe(true)
    expect(h.subscribe).toHaveBeenCalledTimes(selected ? 1 : 0)
    await h.user.clear(left)
    expect(link.getAttribute('aria-disabled')).toBe('true')
    await h.user.clear(right)
    expect(link.getAttribute('aria-disabled')).toBe('true')
    await h.user.click(consent)
    expect(link.getAttribute('aria-disabled')).toBeNull()
    link.focus()
    await h.user.keyboard('{Enter}')
    expect(h.picker().value).toBe(activityB)
    expect(document.activeElement).toBe(h.picker())
    expect(h.dispatch).not.toHaveBeenCalled()
    expect(h.startBatch).not.toHaveBeenCalled()
  },
)

test('activity waits for pair submission and preserves both drafts on definitive refusal', async () => {
  const h = activityNavigation(dockedLocation())
  const pending = Promise.withResolvers<never>()
  h.startBatch.mockImplementationOnce(() => pending.promise)
  await h.user.selectOptions(h.picker(), activityA)
  await h.user.click(screen.getByRole('button', { name: 'Review activity' }))
  await h.user.click(screen.getByRole('button', { name: 'Parallel text review' }))
  await h.user.type(await screen.findByRole('textbox', { name: 'Review 1' }), 'First draft')
  await h.user.type(screen.getByRole('textbox', { name: 'Review 2' }), 'Second draft')
  await h.user.click(screen.getByRole('checkbox'))
  await h.user.click(screen.getByRole('button', { name: 'Send two text reviews' }))
  expect(screen.queryByRole('textbox', { name: 'Review 1' })).toBeNull()
  const link = h.row(activityB)
  const hint = screen.getByText(resources.en.translation.panel.activity.batchDraftHold)
  expect(link.getAttribute('aria-describedby')).toBe(hint.id)
  expect(link.getAttribute('aria-disabled')).toBe('true')
  await h.user.click(link)
  link.focus()
  await h.user.keyboard('{Enter}')
  expect(document.activeElement).toBe(link)
  expect(h.picker().value).toBe(activityA)
  expect(h.subscribe.mock.calls.map(([, params]) => params)).toEqual([{ sessionId: activityA }])

  await act(async () => pending.reject(new RpcCallError('rejected', 'Synthetic refusal')))
  expect((await screen.findByRole('alert')).textContent).toBe(
    resources.en.translation.panel.reviewBatch.refused,
  )
  expect(screen.getByRole('textbox', { name: 'Review 1' })).toHaveProperty('value', 'First draft')
  expect(screen.getByRole('textbox', { name: 'Review 2' })).toHaveProperty('value', 'Second draft')
  expect(screen.getByRole('checkbox')).toHaveProperty('checked', true)
  expect(h.row(activityB).getAttribute('aria-disabled')).toBe('true')
  expect(h.picker().value).toBe(activityA)
  expect(h.startBatch).toHaveBeenCalledExactlyOnceWith({
    runId: expect.any(String),
    projectId: first,
    acknowledged: true,
    texts: ['First draft', 'Second draft'],
  })
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(h.usageCall).not.toHaveBeenCalled()
})

test('an unconfirmed send warns only in its original session on return, with no repeat dispatch', async () => {
  const h = activityNavigation()
  const ack = Promise.withResolvers<{ position: number }>()
  h.dispatch.mockImplementationOnce(() => ack.promise)
  await h.user.selectOptions(h.picker(), activityA)
  await h.user.click(screen.getByRole('button', { name: 'Review activity' }))
  await h.user.type(task(), 'Only for A')
  await h.user.click(send())
  await h.user.click(h.row(activityB))
  expect(h.picker().value).toBe(activityA)
  expect(h.subscribe).toHaveBeenCalledTimes(1)
  await act(async () => ack.reject(new RpcCallError('timeout', 'Synthetic timeout')))
  const warning = resources.en.translation.panel.agent.uncertain
  expect((await screen.findByRole('alert')).textContent).toBe(warning)
  await h.user.click(h.row(activityB))
  expect(h.picker().value).toBe(activityB)
  expect(h.subscribe.mock.lastCall?.[1]).toEqual({ sessionId: activityB })
  expect(screen.queryByText(warning)).toBeNull()
  expect(task().value).toBe('')
  await h.user.selectOptions(h.picker(), activityA)
  expect(screen.getByRole('alert').textContent).toBe(warning)
  expect(task().value).toBe('Only for A')
  await h.user.selectOptions(h.picker(), activityB)
  expect(screen.queryByText(warning)).toBeNull()
  h.row(activityA).focus()
  await h.user.keyboard('{Enter}')
  expect(h.picker().value).toBe(activityA)
  expect(h.subscribe.mock.lastCall?.[1]).toEqual({ sessionId: activityA })
  expect(screen.getByRole('alert').textContent).toBe(warning)
  expect(task().value).toBe('Only for A')
  expect(h.dispatch).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ name: 'agent.message.send' }),
    expect.objectContaining({ sessionId: activityA, text: 'Only for A' }),
  )
  expect(h.startBatch).not.toHaveBeenCalled()
  expect(h.usageCall).not.toHaveBeenCalled()
})

test.each(['en', 'ru'] as const)(
  'uses a distinct spoken Review action, session, status and displayed time (%s)',
  async (language) => {
    const h = setup(undefined, false, language, first)
    const row = activityRow(activityA, first)
    act(() => h.sessions.setState({ ids: [row.id], byId: { [row.id]: row } }))
    const { activity, agent } = resources[language].translation.panel
    await userEvent.click(screen.getByRole('button', { name: activity.title }))
    const listing = within(screen.getByRole('list', { name: activity.sessions }))
    const time = new Intl.DateTimeFormat(language, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(Date.parse(row.lastActivityAt))
    const value = activity.sessionId.replace('{{id}}', row.id.slice(0, 8))
    const button = listing.getByRole('button', {
      name: `${activity.openSession}: ${value}, ${agent.state.idle}, ${time}`,
    })
    expect(button.querySelector('time')?.getAttribute('datetime')).toBe(row.lastActivityAt)
    expect(h.dispatch).not.toHaveBeenCalled()
  },
)

test('inactive Review drafts mark the project without sending or sharing their contents', async () => {
  const h = activityNavigation()
  expect(h.markers.current()).toBeNull()
  await h.user.selectOptions(h.picker(), activityA)
  fireEvent.change(task(), { target: { value: 'Unsent A' } })
  const snapshot = h.markers.current()
  expect(snapshot).not.toBeNull()
  await h.user.selectOptions(h.picker(), activityB)
  expect(task().value).toBe('')
  expect(h.markers.current()).toBe(snapshot)
  await h.user.selectOptions(h.picker(), activityA)
  expect(task().value).toBe('Unsent A')
  fireEvent.change(task(), { target: { value: '' } })
  expect(h.markers.current()).toBeNull()
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(h.startBatch).not.toHaveBeenCalled()
})

test.each(['en', 'ru'] as const)(
  'pausing preserves editable work and blocks submission, including keyboard, without a new request (%s)',
  async (language) => {
    const h = setup(undefined, true, language, first)
    const user = userEvent.setup()
    const strings = resources[language].translation.panel
    await waitFor(() => expect(h.call).toHaveBeenCalledTimes(1))
    const toggle = screen.getByRole('checkbox', {
      name: strings.settings.connections.pause,
    }) as HTMLInputElement
    const text = screen.getByRole('textbox', { name: strings.agent.task }) as HTMLTextAreaElement
    const submit = screen.getByRole('button', { name: strings.agent.send }) as HTMLButtonElement
    toggle.focus()
    await user.keyboard(' ')
    expect(toggle.checked).toBe(true)
    await user.type(text, 'Keep without sending')
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(submit.disabled).toBe(true)
    expect(screen.getByText(strings.settings.connections.paused)).toBeTruthy()
    expect(h.dispatch).not.toHaveBeenCalled()
    expect(h.startBatch).not.toHaveBeenCalled()
    expect(h.call).toHaveBeenCalledTimes(1)
    expect(h.usageCall).not.toHaveBeenCalled()
    await user.click(toggle)
    expect(submit.disabled).toBe(false)
    expect(text.value).toBe('Keep without sending')
    expect(h.dispatch).not.toHaveBeenCalled()
    expect(h.call).toHaveBeenCalledTimes(1)
  },
)

test('pause followed by resume while creating a new session cannot release the old send', async () => {
  const h = setup(undefined, true, 'en', first)
  const user = userEvent.setup()
  const created = Promise.withResolvers<{ position: number; sessionId: string }>()
  h.dispatch.mockImplementationOnce(() => created.promise)
  await user.type(task(), 'Unsent after pause')
  await user.click(send())
  await waitFor(() => expect(h.dispatch).toHaveBeenCalledTimes(1))
  const pause = screen.getByRole('checkbox', {
    name: resources.en.translation.panel.settings.connections.pause,
  })
  await user.click(pause)
  await user.click(pause)
  await act(async () => created.resolve({ position: 1, sessionId: id }))
  expect(h.dispatch.mock.calls.map(([op]) => op.name)).toEqual(['agent.session.create'])
  expect(send().disabled).toBe(false)
  expect(task().value).toBe('Unsent after pause')
  await user.click(send())
  await waitFor(() =>
    expect(h.dispatch.mock.calls.map(([op]) => op.name)).toEqual([
      'agent.session.create',
      'agent.session.create',
      'agent.message.send',
    ]),
  )
})

test('a transient undock invalidates a pending send even if the panel returns immediately', async () => {
  let out = false
  const listeners = new Set<(outside: boolean) => void>()
  const host: PanelWindowLocation = {
    isPoppedOut: () => out,
    onChange(fn) {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
  }
  const h = setup(undefined, true, 'en', first, host)
  const user = userEvent.setup()
  const created = Promise.withResolvers<{ position: number; sessionId: string }>()
  h.dispatch.mockImplementationOnce(() => created.promise)
  await user.type(task(), 'Held in originating panel')
  await user.click(send())
  await waitFor(() => expect(h.dispatch).toHaveBeenCalledTimes(1))
  act(() => {
    for (const next of [true, false]) {
      out = next
      for (const notify of listeners) notify(next)
    }
  })
  await act(async () => created.resolve({ position: 1, sessionId: id }))
  expect(h.dispatch.mock.calls.map(([op]) => op.name)).toEqual(['agent.session.create'])
  expect(task().value).toBe('Held in originating panel')
})

test('a detached Settings button cannot resume sending by reusing its pre-move click', async () => {
  let outside = false
  const watchers = new Set<(outside: boolean) => void>()
  const host: PanelWindowLocation = {
    isPoppedOut: () => outside,
    onChange(fn) {
      watchers.add(fn)
      return () => {
        watchers.delete(fn)
      }
    },
  }
  const h = setup(undefined, true, 'en', first, host)
  const user = userEvent.setup()
  const toggle = screen.getByRole('checkbox', {
    name: resources.en.translation.panel.settings.connections.pause,
  }) as HTMLInputElement
  await user.click(toggle)
  expect(toggle.checked).toBe(true)
  act(() => {
    for (const n of [true, false]) {
      outside = n
      for (const notify of watchers) notify(n)
    }
    fireEvent.click(toggle)
  })
  expect(toggle.checked).toBe(true)
  expect(h.dispatch).not.toHaveBeenCalled()
  await user.click(toggle)
  expect(toggle.checked).toBe(false)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('missing dock authority keeps Settings and all new sends disabled while allowing review reads', async () => {
  const h = setup(undefined, true, 'en', first, null)
  const user = userEvent.setup()
  const copy = resources.en.translation.panel
  await waitFor(() => expect(h.call).toHaveBeenCalledExactlyOnceWith(getReviewAvailability, {}))
  expect(await screen.findByText('Configured on the server')).toBeTruthy()
  const toggle = screen.getByRole('checkbox', {
    name: copy.settings.connections.pause,
  }) as HTMLInputElement
  expect(toggle.disabled).toBe(true)
  expect(toggle.checked).toBe(false)
  await user.click(toggle)
  expect(toggle.checked).toBe(false)

  await user.type(task(), 'Unsent without a known dock')
  expect(send().disabled).toBe(true)
  await user.keyboard('{Control>}{Enter}{/Control}')
  fireEvent.submit(task().form!)
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(task().value).toBe('Unsent without a known dock')
  expect(screen.getByText(copy.settings.connections.dockedSend)).toBeTruthy()
  expect(screen.getByText(copy.settings.connections.dockedControl)).toBeTruthy()
  await user.click(screen.getByRole('button', { name: copy.activity.title }))
  expect(screen.getByRole('button', { name: copy.reviewBatch.title })).toHaveProperty(
    'disabled',
    true,
  )

  const row = activityRow(activityA, first)
  act(() => h.sessions.setState({ ids: [row.id], byId: { [row.id]: row } }))
  await user.selectOptions(screen.getByRole('combobox', { name: copy.agent.session }), row.id)
  await screen.findByRole('log')
  const failure: AgentItem = {
    id: second,
    sessionId: row.id,
    turnId: id,
    seq: 1,
    kind: 'turn_end',
    createdAt: NOW,
    parentToolCallItemId: null,
    outcome: 'failed',
    durationMs: null,
    usage: null,
    costUsd: null,
    error: { code: 'agent_failed', message: 'Agent turn failed.' },
  }
  act(() => h.events().delta({ upsert: [failure], remove: [] }))
  const retry = await screen.findByRole('button', { name: 'Retry failed task' })
  expect(retry).toHaveProperty('disabled', true)
  await user.click(retry)
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(h.startBatch).not.toHaveBeenCalled()
  expect(h.usageCall).not.toHaveBeenCalled()
  expect(h.subscribe.mock.calls.map(([, params]) => params)).toEqual([{ sessionId: row.id }])
})

function historyPair(projectId: string): ReviewBatchHistory {
  return {
    kind: 'ready',
    items: [
      {
        receipt: { projectId, runId: id, sessionIds: [activityA, activityB] },
        acceptedAt: NOW,
        phases: ['completed', 'failed'],
      },
    ],
    more: false,
  }
}
const runHistory = () => within(screen.getByRole('region', { name: 'Recent paired reviews' }))

test('recent pair history is explicitly read for the selected project and opens only its real session, preserving drafts', async () => {
  const h = setup(undefined, false, 'en', first)
  const user = userEvent.setup()
  const a = activityRow(activityA, first)
  const b = activityRow(activityB, first)
  act(() => h.sessions.setState({ ids: [a.id, b.id], byId: { [a.id]: a, [b.id]: b } }))
  h.historyCall.mockResolvedValueOnce(historyPair(first))
  expect(h.historyCall).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Review activity' }))
  expect(runHistory().getByText('Alpha')).toBeTruthy()
  expect(h.historyCall).not.toHaveBeenCalled()
  await user.type(task(), 'Keep separate draft')
  const load = runHistory().getByRole('button', { name: 'Load recent pairs' })
  load.focus()
  await user.keyboard('{Enter}')
  expect(await runHistory().findByText('Completed')).toBeTruthy()
  expect(runHistory().getByText('Failed')).toBeTruthy()
  expect(runHistory().getByText('Pair ' + id.slice(0, 8))).toBeTruthy()
  expect(runHistory().getByText('Session ' + a.id.slice(0, 8))).toBeTruthy()
  expect(runHistory().getByText('Session ' + b.id.slice(0, 8))).toBeTruthy()
  expect(runHistory().getByText('Accepted:', { exact: false })).toBeTruthy()
  expect(h.historyCall).toHaveBeenCalledExactlyOnceWith({ projectId: first })
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(h.startBatch).not.toHaveBeenCalled()
  expect(h.usageCall).not.toHaveBeenCalled()
  await user.click(
    runHistory().getByRole('button', {
      name: 'Open Review 2 transcript: Session ' + b.id.slice(0, 8),
    }),
  )
  const picker = screen.getByRole('combobox', { name: 'Session' }) as HTMLSelectElement
  expect(picker.value).toBe(b.id)
  expect(document.activeElement).toBe(picker)
  expect(task().value).toBe('')
  await user.selectOptions(picker, '')
  expect(task().value).toBe('Keep separate draft')
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(h.historyCall).toHaveBeenCalledTimes(1)
})

test('history transcript navigation is blocked while the existing pair has an unsent draft and consent', async () => {
  const h = setup(undefined, false, 'en', first)
  const user = userEvent.setup()
  const a = activityRow(activityA, first)
  act(() => h.sessions.setState({ ids: [a.id], byId: { [a.id]: a } }))
  h.historyCall.mockResolvedValueOnce(historyPair(first))
  await user.click(screen.getByRole('button', { name: 'Review activity' }))
  await user.click(runHistory().getByRole('button', { name: 'Load recent pairs' }))
  const open = await runHistory().findByRole('button', {
    name: 'Open Review 1 transcript: Session ' + a.id.slice(0, 8),
  })
  expect(runHistory().queryByRole('button', { name: /Open Review 2 transcript/ })).toBeNull()
  const pair = within(screen.getByRole('region', { name: 'Parallel text review' }))
  await user.click(pair.getByRole('button', { name: 'Parallel text review' }))
  const draft = await pair.findByRole('textbox', { name: 'Review 1' })
  await user.type(draft, 'Keep this paired draft')
  await user.click(pair.getByRole('checkbox'))
  expect(open).toHaveProperty('disabled', true)
  await user.click(open)
  expect(screen.getByRole('combobox', { name: 'Session' })).toHaveProperty('value', '')
  expect(draft).toHaveProperty('value', 'Keep this paired draft')
  expect(pair.getByRole('checkbox')).toHaveProperty('checked', true)
  expect(h.historyCall).toHaveBeenCalledTimes(1)
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(h.startBatch).not.toHaveBeenCalled()
})

test('a pending history reply is dropped on project change, and another project is read only on explicit action', async () => {
  const h = setup()
  const user = userEvent.setup()
  await user.selectOptions(selection(), first)
  await user.click(screen.getByRole('button', { name: 'Review activity' }))
  const late = Promise.withResolvers<ReviewBatchHistory>()
  h.historyCall.mockReturnValueOnce(late.promise)
  await user.click(runHistory().getByRole('button', { name: 'Load recent pairs' }))
  expect(runHistory().getByText('Loading local pair history…')).toBeTruthy()
  await user.selectOptions(selection(), second)
  await act(async () => late.resolve(historyPair(first)))
  expect(runHistory().getByText('Beta')).toBeTruthy()
  expect(runHistory().queryByText('Completed')).toBeNull()
  expect(h.historyCall).toHaveBeenCalledTimes(1)
  h.historyCall.mockResolvedValueOnce(historyPair(second))
  await user.click(runHistory().getByRole('button', { name: 'Load recent pairs' }))
  expect(await runHistory().findByText('Completed')).toBeTruthy()
  expect(h.historyCall.mock.calls).toEqual([[{ projectId: first }], [{ projectId: second }]])
  expect(runHistory().queryByRole('button', { name: /Open Review [12] transcript/ })).toBeNull()
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(h.startBatch).not.toHaveBeenCalled()
})

test('connection churn invalidates a pending history and the old load handler without replaying it', async () => {
  const h = setup(undefined, false, 'en', first)
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Review activity' }))
  const stale = runHistory().getByRole('button', { name: 'Load recent pairs' })
  const connector = h.connection.getState()
  act(() => {
    h.connection.setState({ status: 'connecting', attempt: 1 }, true)
    h.connection.setState(connector, true)
    fireEvent.click(stale)
  })
  expect(h.historyCall).not.toHaveBeenCalled()
  const late = Promise.withResolvers<ReviewBatchHistory>()
  h.historyCall.mockReturnValueOnce(late.promise)
  await user.click(runHistory().getByRole('button', { name: 'Load recent pairs' }))
  expect(h.historyCall).toHaveBeenCalledTimes(1)
  act(() => {
    h.connection.setState({ status: 'connecting', attempt: 2 }, true)
    h.connection.setState(connector, true)
  })
  await act(async () => late.resolve(historyPair(first)))
  expect(runHistory().queryByText('Completed')).toBeNull()
  expect(h.historyCall).toHaveBeenCalledTimes(1)
  h.historyCall.mockResolvedValueOnce(historyPair(first))
  await user.click(runHistory().getByRole('button', { name: 'Load recent pairs' }))
  expect(await runHistory().findByText('Completed')).toBeTruthy()
  h.historyCall.mockResolvedValueOnce(historyPair(second))
  await user.click(runHistory().getByRole('button', { name: 'Refresh recent pairs' }))
  expect(
    await runHistory().findByText(resources.en.translation.panel.reviewHistory.unavailable),
  ).toBeTruthy()
  expect(runHistory().queryByText('Completed')).toBeNull()
  expect(h.historyCall.mock.calls).toEqual([
    [{ projectId: first }],
    [{ projectId: first }],
    [{ projectId: first }],
  ])
})

test('history remounts exactly once beside an open pair without changing pair draft or reconnect behavior', async () => {
  const h = setup(undefined, false, 'en', first)
  const user = userEvent.setup()
  const name = { name: 'Recent paired reviews' }
  await user.click(screen.getByRole('button', { name: 'Review activity' }))
  const pair = within(screen.getByRole('region', { name: 'Parallel text review' }))
  await user.click(pair.getByRole('button', { name: 'Parallel text review' }))
  const draft = await pair.findByRole('textbox', { name: 'Review 1' })
  await user.type(draft, 'Keep this paired draft')
  await user.click(pair.getByRole('checkbox'))
  const late = Promise.withResolvers<ReviewBatchHistory>()
  h.historyCall.mockReturnValueOnce(late.promise)
  await user.click(runHistory().getByRole('button', { name: 'Load recent pairs' }))
  expect(runHistory().getByText('Loading local pair history…')).toBeTruthy()

  // The collection goes stale while the connection and pair editor remain the same.
  // History must unmount and remount, never leave an orphan next to the existing pair.
  act(() => h.sessions.setState({ status: 'stale' }))
  expect(screen.queryAllByRole('region', name)).toHaveLength(0)
  expect(screen.getAllByRole('region', { name: 'Parallel text review' })).toHaveLength(1)
  act(() => h.sessions.setState({ status: 'ready' }))
  expect(screen.getAllByRole('region', name)).toHaveLength(1)
  expect(runHistory().getAllByRole('button', { name: 'Load recent pairs' })).toHaveLength(1)
  expect(await pair.findByRole('textbox', { name: 'Review 1' })).toHaveProperty(
    'value',
    'Keep this paired draft',
  )
  expect(pair.getByRole('checkbox')).toHaveProperty('checked', true)
  await act(async () => late.resolve(historyPair(first)))
  expect(runHistory().queryByText('Completed')).toBeNull()
  expect(h.historyCall).toHaveBeenCalledTimes(1)
  h.historyCall.mockResolvedValueOnce(historyPair(first))
  await user.click(runHistory().getByRole('button', { name: 'Load recent pairs' }))
  expect(await runHistory().findByText('Completed')).toBeTruthy()
  expect(h.historyCall).toHaveBeenCalledTimes(2)

  // A real connection transition still clears pair text and consent, as before.
  const link = h.connection.getState()
  act(() =>
    h.connection.setState(
      { status: 'reconnecting', attempt: 1, retryAt: 0, reason: 'fixture' },
      true,
    ),
  )
  expect(screen.queryAllByRole('region', name)).toHaveLength(0)
  act(() => h.connection.setState(link, true))
  expect(screen.getAllByRole('region', name)).toHaveLength(1)
  expect(runHistory().getAllByRole('button', { name: 'Load recent pairs' })).toHaveLength(1)
  expect(await pair.findByRole('textbox', { name: 'Review 1' })).toHaveProperty('value', '')
  expect(pair.getByRole('checkbox')).toHaveProperty('checked', false)
  expect(runHistory().queryByText('Completed')).toBeNull()
  expect(h.historyCall).toHaveBeenCalledTimes(2)
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(h.startBatch).not.toHaveBeenCalled()
})

test('same-batch undock and return rejects the previous history load and drops a late result', async () => {
  let popped = false
  const watchers = new Set<(outside: boolean) => void>()
  const host: PanelWindowLocation = {
    isPoppedOut: () => popped,
    onChange(fn) {
      watchers.add(fn)
      return () => void watchers.delete(fn)
    },
  }
  const h = setup(undefined, false, 'en', first, host)
  const user = userEvent.setup()
  function move() {
    for (const next of [true, false]) {
      popped = next
      for (const notify of watchers) notify(next)
    }
  }
  await user.click(screen.getByRole('button', { name: 'Review activity' }))
  const old = runHistory().getByRole('button', { name: 'Load recent pairs' })
  act(() => {
    move()
    fireEvent.click(old)
  })
  expect(h.historyCall).not.toHaveBeenCalled()
  const late = Promise.withResolvers<ReviewBatchHistory>()
  h.historyCall.mockReturnValueOnce(late.promise)
  await user.click(runHistory().getByRole('button', { name: 'Load recent pairs' }))
  act(move)
  await act(async () => late.resolve(historyPair(first)))
  expect(runHistory().queryByText('Completed')).toBeNull()
  expect(h.historyCall).toHaveBeenCalledTimes(1)
  await user.click(runHistory().getByRole('button', { name: 'Load recent pairs' }))
  expect(
    await runHistory().findByText(resources.en.translation.panel.reviewHistory.empty),
  ).toBeTruthy()
  expect(h.historyCall).toHaveBeenCalledTimes(2)
})

test('an older server shows honest Russian unavailable history and never dispatches an agent command', async () => {
  const h = setup(undefined, false, 'ru', first)
  const user = userEvent.setup()
  const { activity, reviewHistory } = resources.ru.translation.panel
  h.historyCall.mockRejectedValueOnce(new RpcCallError('unknown_method', 'Synthetic older server'))
  await user.click(screen.getByRole('button', { name: activity.title }))
  const history = within(screen.getByRole('region', { name: reviewHistory.title }))
  const load = history.getByRole('button', { name: reviewHistory.load })
  load.focus()
  await user.keyboard('{Enter}')
  expect(await history.findByText(reviewHistory.unavailable)).toBeTruthy()
  expect(history.queryByText('Synthetic older server')).toBeNull()
  expect(h.historyCall).toHaveBeenCalledExactlyOnceWith({ projectId: first })
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(h.startBatch).not.toHaveBeenCalled()
})

const projectTokensButton = () => screen.getByRole('button', { name: 'Show recent project tokens' })
const projectMeasurement = {
  kind: 'reported',
  inputTokens: 0,
  outputTokens: 19,
  contributingSessions: 2,
  validForMs: 300_000,
} as const
const measuredText = 'Measured sessions: 2 · 0 input tokens · 19 output tokens'

async function showProjectActivity(h: ReturnType<typeof setup>) {
  await userEvent.selectOptions(selection(), first)
  await userEvent.click(screen.getByRole('button', { name: 'Review activity' }))
  expect(h.projectUsageCall).not.toHaveBeenCalled()
  return projectTokensButton()
}

test('a project token request is manual, coalesces clicks, and does not start Review', async () => {
  const h = setup()
  const button = await showProjectActivity(h)
  const reply = Promise.withResolvers<ProjectReviewTokenUsage>()
  h.projectUsageCall.mockReturnValueOnce(reply.promise)
  fireEvent.click(button)
  fireEvent.click(button)
  expect(h.projectUsageCall).toHaveBeenCalledExactlyOnceWith({ projectId: first })
  await act(async () => reply.resolve(projectMeasurement))
  expect(screen.getByText(measuredText)).toBeTruthy()
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(h.usageCall).not.toHaveBeenCalled()
  expect(h.startBatch).not.toHaveBeenCalled()
  await userEvent.selectOptions(selection(), second)
  expect(screen.queryByText(measuredText)).toBeNull()
  await userEvent.selectOptions(selection(), first)
  const overview = screen.getByRole('button', { name: 'Across projects' })
  await userEvent.click(overview)
  expect(screen.queryByRole('button', { name: 'Show recent project tokens' })).toBeNull()
  await userEvent.click(overview)
  expect(projectTokensButton()).toBeTruthy()
  expect(screen.queryByText(measuredText)).toBeNull()
  expect(h.projectUsageCall).toHaveBeenCalledTimes(1)
})

test.each(['project', 'session', 'connection'] as const)(
  'a %s collection or link change and rollback retires the pending project measurement',
  async (kind) => {
    const h = setup()
    const button = await showProjectActivity(h)
    const old = Promise.withResolvers<ProjectReviewTokenUsage>()
    h.projectUsageCall.mockReturnValueOnce(old.promise)
    fireEvent.click(button)
    act(() => {
      if (kind === 'connection') {
        const original = h.connection.getState()
        h.connection.setState({ status: 'connecting', attempt: 2 }, true)
        h.connection.setState(original, true)
      } else if (kind === 'session') {
        const original = h.sessions.getState()
        h.sessions.setState({ status: 'stale' })
        h.sessions.setState(original, true)
      } else {
        const original = h.projects.getState()
        h.projects.setState({ ids: [] })
        h.projects.setState(original, true)
      }
    })
    await act(async () => old.resolve(projectMeasurement))
    expect(screen.queryByText(measuredText)).toBeNull()
    expect(h.projectUsageCall).toHaveBeenCalledTimes(1)
    h.projectUsageCall.mockResolvedValueOnce(projectMeasurement)
    await act(async () => fireEvent.click(projectTokensButton()))
    expect(screen.getByText(measuredText)).toBeTruthy()
    act(() => h.sessions.setState({ seq: h.sessions.getState().seq + 1 }))
    expect(screen.queryByText(measuredText)).toBeNull()
    expect(h.projectUsageCall).toHaveBeenCalledTimes(2)
  },
)

test('timed-out, unexpected, and expired project measurements never become costs or zeros', async () => {
  const h = setup()
  const button = await showProjectActivity(h)
  vi.useFakeTimers()
  try {
    const delayed = Promise.withResolvers<ProjectReviewTokenUsage>()
    h.projectUsageCall.mockReturnValueOnce(delayed.promise)
    fireEvent.click(button)
    act(() => vi.advanceTimersByTime(250))
    await act(async () => delayed.resolve({ ...projectMeasurement, validForMs: 100 }))
    expect(screen.getByText('No recent project measurements available.')).toBeTruthy()
    expect(screen.queryByText(measuredText)).toBeNull()
    h.projectUsageCall.mockResolvedValueOnce({ ...projectMeasurement, contributingSessions: 33 })
    await act(async () => fireEvent.click(button))
    expect(screen.getByText('No recent project measurements available.')).toBeTruthy()
    h.projectUsageCall.mockResolvedValueOnce({ ...projectMeasurement, validForMs: 100 })
    await act(async () => fireEvent.click(button))
    expect(screen.getByText(measuredText)).toBeTruthy()
    act(() => vi.advanceTimersByTime(101))
    expect(screen.queryByText(measuredText)).toBeNull()
    expect(screen.getByText('No recent project measurements available.')).toBeTruthy()
    expect(h.projectUsageCall).toHaveBeenCalledTimes(3)
  } finally {
    vi.useRealTimers()
  }
})

test('only an inspected, docked project on a readable connection offers project measurements', async () => {
  const listeners = new Set<(outside: boolean) => void>()
  let outside = false
  const h = setup(undefined, false, 'en', null, {
    isPoppedOut: () => outside,
    onChange(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  })
  const button = await showProjectActivity(h)
  const reply = Promise.withResolvers<ProjectReviewTokenUsage>()
  h.projectUsageCall.mockReturnValueOnce(reply.promise)
  fireEvent.click(button)
  act(() => {
    outside = true
    for (const notify of listeners) notify(outside)
  })
  expect(screen.queryByRole('button', { name: 'Show recent project tokens' })).toBeNull()
  await act(async () => reply.resolve(projectMeasurement))
  act(() => {
    outside = false
    for (const notify of listeners) notify(outside)
  })
  expect(projectTokensButton()).toBeTruthy()
  expect(screen.queryByText(measuredText)).toBeNull()
  const link = h.connection.getState()
  if (link.status !== 'open') throw Error('Expected open test connection')
  act(() =>
    h.connection.setState({ ...link, session: { ...link.session, scopes: ['write'] } }, true),
  )
  expect(screen.queryByRole('button', { name: 'Show recent project tokens' })).toBeNull()
  expect(h.projectUsageCall).toHaveBeenCalledTimes(1)
})

test('project round trip in one event batch cannot revive the preceding measurement', async () => {
  const h = setup()
  const button = await showProjectActivity(h)
  const reply = Promise.withResolvers<ProjectReviewTokenUsage>()
  h.projectUsageCall.mockReturnValueOnce(reply.promise)
  fireEvent.click(button)
  const picker = selection()
  act(() => {
    fireEvent.change(picker, { target: { value: second } })
    fireEvent.change(picker, { target: { value: first } })
  })
  await act(async () => reply.resolve(projectMeasurement))
  expect(screen.queryByText(measuredText)).toBeNull()
  expect(projectTokensButton()).toBeTruthy()
  expect(h.projectUsageCall).toHaveBeenCalledTimes(1)
})

test('a blocked overview transition leaves the current project snapshot and paired draft intact', async () => {
  const h = setup()
  const button = await showProjectActivity(h)
  h.projectUsageCall.mockResolvedValueOnce(projectMeasurement)
  await act(async () => fireEvent.click(button))
  expect(screen.getByText(measuredText)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Parallel text review' }))
  const draft = await screen.findByRole('textbox', { name: 'Review 1' })
  const toggle = screen.getByRole('button', { name: 'Across projects' })
  act(() => {
    fireEvent.change(draft, { target: { value: 'Keep the paired draft' } })
    toggle.click()
  })
  expect(toggle.getAttribute('aria-disabled')).toBe('true')
  expect(toggle.getAttribute('aria-pressed')).toBe('false')
  expect(screen.getByText(measuredText)).toBeTruthy()
  fireEvent.click(toggle)
  expect(screen.getByText(measuredText)).toBeTruthy()
  expect(draft).toHaveProperty('value', 'Keep the paired draft')
  await userEvent.clear(draft)
  await userEvent.click(toggle)
  expect(toggle.getAttribute('aria-pressed')).toBe('true')
  expect(screen.queryByText(measuredText)).toBeNull()
  expect(h.projectUsageCall).toHaveBeenCalledTimes(1)
  expect(h.startBatch).not.toHaveBeenCalled()
  expect(h.dispatch).not.toHaveBeenCalled()
})
