import { RpcCallError, type ClientSession, type CollectionState } from '@braskit/client-core'
import { agentSessionsTopic, type AgentItem, type AgentSession } from '@braskit/contracts'
import { createI18n } from '@braskit/i18n'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { AppProviders } from '../../providers.tsx'
import { fakeProjectsSession, project } from '../projects/fake-session.ts'
import { agentPanel } from './AgentPanel.tsx'

afterEach(cleanup)

const first = '00000000-0000-4000-8000-000000000001'
const second = '00000000-0000-4000-8000-000000000002'
const id = '00000000-0000-4000-8000-000000000003'

type Listener = {
  snapshot(page: { items: AgentItem[]; hasMore: boolean }): void
  delta(change: { upsert: AgentItem[]; remove: string[] }): void
}

function setup() {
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
  const dispatch = vi.fn(async (def: { name: string }, _input: unknown) => {
    if (def.name === 'agent.session.create') {
      const row = {
        id,
        projectId: first,
        provider: 'openai-review',
        status: 'idle',
      } as AgentSession
      sessions.setState({ ids: [id], byId: { [id]: row } })
      return { position: 1, sessionId: id }
    }
    return { position: 2 }
  })
  const client = {
    ...session,
    collection: (topic: { name: string }) =>
      topic.name === agentSessionsTopic.name ? sessions : store,
    dispatch,
    rpc: { subscribe },
  } as unknown as ClientSession
  const Panel = agentPanel.component
  render(
    <AppProviders i18n={createI18n('en')} session={client}>
      <Panel params={{}} panelId="agent" api={{ setTitle() {}, close() {}, updateParams() {} }} />
    </AppProviders>,
  )
  return { dispatch, subscribe, unsubscribe, connection, events: () => events }
}

const selection = () => screen.getByRole('combobox', { name: 'Choose a project' })
const task = () => screen.getByRole('textbox') as HTMLTextAreaElement
const send = () => screen.getByRole('button', { name: 'Send task' }) as HTMLButtonElement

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
