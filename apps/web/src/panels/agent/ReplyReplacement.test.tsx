import type { ClientSession, CollectionState } from '@braskit/client-core'
import {
  agentSessionsTopic,
  agentTranscriptTopic,
  getReviewAvailability,
  type AgentItem,
  type AgentSession,
  type AgentLivePatch,
  type AgentLiveSnapshot,
} from '@braskit/contracts'
import { createI18n, resources } from '@braskit/i18n'
import type { PanelWindowLocation } from '@braskit/workbench'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import { AppProviders, WorkbenchProjectContext } from '../../providers.tsx'
import { createReviewHandoff } from '../../review-handoff/model.ts'
import { ReviewHandoffContext } from '../../review-handoff/scope.ts'
import { fakeProjectsSession, project } from '../projects/fake-session.ts'
import {
  alpha,
  beta,
  fixtureId,
  replacement,
  replyText,
  reviewRows,
  reviewSession,
  sessionId,
} from './reply-replacement-test-fixture.ts'
import { Transcript } from './Transcript.tsx'

afterEach(cleanup)

type Entries = {
  snapshot(value: { items: readonly AgentItem[]; hasMore: boolean }): void
  delta(value: { upsert: readonly AgentItem[]; remove: string[] }): void
  resumed(): void
  end(): void
}
type Live = {
  snapshot(value: AgentLiveSnapshot): void
  live(value: AgentLivePatch): void
}

function setup(language: 'en' | 'ru' = 'en', row = reviewSession()) {
  const fixture = fakeProjectsSession([project(alpha, 'Alpha'), project(beta, 'Beta')])
  const sessions = createStore<CollectionState<AgentSession>>(() => ({
    status: 'ready',
    ids: [sessionId],
    seq: 1,
    byId: { [sessionId]: row },
  }))
  let entries: Entries | undefined
  let live: Live | undefined
  const subscribe = vi.fn((_topic: unknown, _params: unknown, listener: Entries) => {
    entries = listener
    return () => {}
  })
  const subscribeLive = vi.fn((_topic: unknown, _params: unknown, listener: Live) => {
    live = listener
    listener.snapshot({ turnId: null, blocks: [] })
    return () => {}
  })
  const call = vi.fn(async (method: { name: string }, _params: unknown) => {
    if (method.name !== getReviewAvailability.name) throw Error('Unexpected fixture RPC')
    return { configured: false }
  })
  const client = {
    ...fixture.session,
    collection: (topic: { name: string }) =>
      topic.name === agentSessionsTopic.name ? sessions : fixture.store,
    rpc: { call, subscribe, subscribeLive },
  } as unknown as ClientSession
  const broker = createReviewHandoff(alpha, client)
  const listeners = new Set<(outside: boolean) => void>()
  let outside = false
  const location: PanelWindowLocation = {
    isPoppedOut: () => outside,
    onChange(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
  function move(value: boolean) {
    outside = value
    for (const listener of listeners) listener(value)
  }
  let selected = true
  const selection = () => selected
  let local = 'old 😀'
  const apply = vi.fn((permit: () => boolean, text: string) => {
    if (!permit()) return false
    local = text
    return true
  })
  const bind = () =>
    broker.replacement.bind(alpha, client, (text) => ({
      name: 'chosen.txt',
      oldText: local,
      permits: () => local === 'old 😀',
      apply: (permit) => apply(permit, text),
    }))
  let detach = bind()
  const i18n = createI18n(language)
  function Source() {
    const active = useStore(sessions).byId[sessionId]
    return (
      <Transcript
        sessionId={sessionId}
        activeTurnId={active?.activeTurnId ?? null}
        retry={async () => {
          throw Error('Unexpected fixture Retry')
        }}
        retryEnabled={false}
        retrying={null}
        retryLocked={undefined}
        replacementLocation={location}
        replacementPermits={selection}
      />
    )
  }
  function tree(projectId: string | null) {
    return (
      <AppProviders i18n={i18n} session={client}>
        <WorkbenchProjectContext value={projectId}>
          <ReviewHandoffContext value={broker}>
            <Source />
          </ReviewHandoffContext>
        </WorkbenchProjectContext>
      </AppProviders>
    )
  }
  const view = render(tree(alpha))
  const rows = reviewRows()
  const snapshot = (items: readonly AgentItem[] = rows, hasMore = false) =>
    act(() => entries!.snapshot({ items, hasMore }))
  const delta = (upsert: readonly AgentItem[], remove: string[] = []) =>
    act(() => entries!.delta({ upsert, remove }))
  const user = userEvent.setup()
  const labels = resources[language].translation.panel.agent.replacement
  function source() {
    return screen.getByRole('textbox', { name: labels.selection }) as HTMLTextAreaElement
  }
  async function openSelection(text = replacement) {
    await user.click(screen.getByRole('button', { name: labels.select }))
    const element = source()
    expect(element.readOnly).toBe(true)
    const start = element.value.indexOf(text)
    expect(start).toBeGreaterThanOrEqual(0)
    element.setSelectionRange(start, start + text.length)
    fireEvent.select(element)
    return element
  }
  async function prepare(text = replacement) {
    const element = await openSelection(text)
    await user.click(screen.getByRole('button', { name: labels.preview }))
    const dialog = await screen.findByRole('alertdialog', { name: labels.title })
    return { element, dialog }
  }
  return {
    ...fixture,
    ...view,
    user,
    labels,
    client,
    sessions,
    rows,
    row,
    broker,
    apply,
    call,
    subscribe,
    subscribeLive,
    snapshot,
    delta,
    entries: () => entries!,
    live: () => live!,
    move,
    tree,
    openSelection,
    prepare,
    local: () => local,
    source,
    select: (value: boolean) => {
      selected = value
    },
    rebind: () => {
      detach()
      detach = bind()
    },
    unbind: () => detach(),
  }
}

const selectButton = () => screen.queryByRole('button', { name: 'Select reply text' })
const previewButton = () => screen.getByRole('button', { name: 'Preview local replacement' })
const applyButton = () => screen.getByRole('button', { name: 'Apply to local draft' })

test('latest durable reply offers the exact selected literal preview, Cancel is inert, Apply consumes the local target once', async () => {
  const h = setup()
  const older = reviewRows(1, 'Older response')
  const recent = reviewRows(4)
  act(() => h.sessions.setState({ byId: { [sessionId]: reviewSession({ nextSeq: 7 }) } }))
  h.snapshot([...older, ...recent])
  expect(h.subscribe).toHaveBeenCalledWith(agentTranscriptTopic, { sessionId }, expect.any(Object))
  await waitFor(() => expect(h.call).toHaveBeenCalledExactlyOnceWith(getReviewAvailability, {}))
  expect(h.subscribeLive).toHaveBeenCalledTimes(1)
  const controls = screen.getAllByRole('button', { name: 'Select reply text' })
  expect(controls).toHaveLength(1)
  const { dialog, element } = await h.prepare()
  expect(element.value).toBe(replyText.replace(/\r\n?/g, '\n'))
  const old = within(dialog).getByRole('region', { name: 'Selected draft text (6 UTF-16 units)' })
  const next = within(dialog).getByRole('region', {
    name: 'Selected reply text (' + replacement.length + ' UTF-16 units)',
  })
  expect(old.textContent).toBe('old 😀')
  expect(next.textContent).toBe(replacement)
  expect(next.querySelector('b')).toBeNull()
  expect(within(dialog).getByText('Draft: chosen.txt')).toBeTruthy()
  expect(h.local()).toBe('old 😀')
  expect(h.apply).not.toHaveBeenCalled()
  await h.user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(h.apply).not.toHaveBeenCalled()
  expect(h.local()).toBe('old 😀')
  const input = h.source()
  const start = input.value.indexOf(replacement)
  input.setSelectionRange(start, start + replacement.length)
  fireEvent.select(input)
  await h.user.click(previewButton())
  await screen.findByRole('alertdialog', { name: h.labels.title })
  const button = applyButton()
  await h.user.click(button)
  expect(h.local()).toBe(replacement)
  expect(h.apply).toHaveBeenCalledTimes(1)
  expect(await screen.findByText('Replacement applied to local draft.')).toBeTruthy()
  button.click()
  expect(h.apply).toHaveBeenCalledTimes(1)
  expect(h.broker.replacement.offer(alpha, h.client, 'other', () => true)).toBeNull()
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(h.call).toHaveBeenCalledTimes(1)
})

test('an incomplete page, failed latest turn, duplicate snapshot and invalid delta cannot authorize a reply', () => {
  const h = setup()
  const [user, reply, end] = h.rows
  if (end?.kind !== 'turn_end' || !reply || !user) throw Error('Expected fixture')
  h.snapshot([reply, end], true)
  expect(selectButton()).toBeNull()
  h.snapshot([
    user,
    reply,
    { ...end, outcome: 'failed', error: { code: 'synthetic', message: 'Failure' } },
  ])
  expect(selectButton()).toBeNull()
  h.snapshot([user, reply, reply, end])
  expect(selectButton()).toBeNull()
  h.snapshot(h.rows, true) // Only older history is omitted; the complete latest turn is retained.
  expect(selectButton()).toBeTruthy()
  h.delta([reply, reply])
  expect(selectButton()).toBeNull()
  h.snapshot()
  expect(selectButton()).toBeTruthy()
  act(() => h.entries().resumed())
  expect(selectButton()).toBeNull()
  h.delta([])
  expect(selectButton()).toBeNull()
  h.snapshot()
  expect(selectButton()).toBeNull()
  act(() => h.entries().end())
  expect(selectButton()).toBeNull()
  expect(h.apply).not.toHaveBeenCalled()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('the old transcript subscription cannot mint a source proof after exact connection ABA', () => {
  const h = setup()
  h.snapshot()
  expect(selectButton()).toBeTruthy()
  const original = h.connection.getState()
  const obsolete = h.entries()
  act(() => {
    h.connection.setState({ status: 'connecting', attempt: 1 }, true)
    h.connection.setState(original, true)
    obsolete.snapshot({ items: h.rows, hasMore: false })
  })
  expect(h.connection.getState()).toBe(original)
  expect(selectButton()).toBeNull()
  act(() => {
    obsolete.delta({ upsert: [...h.rows], remove: [] })
    obsolete.snapshot({ items: h.rows, hasMore: false })
  })
  expect(selectButton()).toBeNull()
  expect(screen.getByText(/before/)).toBeTruthy() // Historical display is not proof.
  expect(h.apply).not.toHaveBeenCalled()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('a terminal subscription failure cannot grant replacement again through its old callbacks', () => {
  const h = setup()
  h.snapshot()
  expect(selectButton()).toBeTruthy()
  const closed = h.entries()
  act(() => closed.end())
  expect(selectButton()).toBeNull()
  act(() => closed.snapshot({ items: h.rows, hasMore: false }))
  expect(selectButton()).toBeNull()
})

test('a live assistant block and a completed older turn are not offered during a newer run', () => {
  const turn = fixtureId(900)
  const h = setup('en', reviewSession({ status: 'running', activeTurnId: turn }))
  h.snapshot()
  act(() =>
    h.live().live({
      turnId: turn,
      reset: true,
      append: [
        {
          kind: 'assistant_text',
          itemId: fixtureId(901),
          parentToolCallItemId: null,
          text: 'Provisional agent text',
        },
      ],
      end: [],
    }),
  )
  expect(screen.getByTestId('agent-live-preview').textContent).toContain('Provisional agent text')
  expect(selectButton()).toBeNull()
  expect(h.apply).not.toHaveBeenCalled()
})

test('a hidden or different-project session cannot open replacement selection', async () => {
  const h = setup('en', reviewSession({ projectId: beta }))
  h.snapshot()
  expect(selectButton()).toBeNull()
  act(() => h.sessions.setState({ byId: { [sessionId]: reviewSession() } }))
  expect(selectButton()).toBeTruthy()
  h.select(false)
  await h.user.click(selectButton()!)
  expect(screen.queryByRole('textbox', { name: 'Reply text (read-only)' })).toBeNull()
  expect(h.apply).not.toHaveBeenCalled()
})

test.each([
  'proof',
  'session',
  'registration',
  'connection',
  'dock',
  'project',
  'selection',
  'target',
] as const)(
  'a preview loses its source and cannot apply after %s ABA or retirement',
  async (change) => {
    const h = setup()
    h.snapshot()
    const { element } = await h.prepare()
    const stale = applyButton()
    const connection = h.connection.getState()
    const row = h.sessions.getState().byId[sessionId]!
    const oldStart = element.selectionStart
    const oldEnd = element.selectionEnd
    act(() => {
      if (change === 'proof') {
        h.entries().resumed()
        h.entries().snapshot({ items: h.rows, hasMore: false })
      } else if (change === 'session') {
        h.sessions.setState({
          byId: { [sessionId]: reviewSession({ status: 'running', activeTurnId: fixtureId(910) }) },
        })
        h.sessions.setState({ byId: { [sessionId]: row } })
      } else if (change === 'registration') {
        h.confirm({ remove: [alpha] })
        h.confirm({ upsert: [project(alpha, 'Alpha')] })
      } else if (change === 'connection') {
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(connection, true)
      } else if (change === 'dock') {
        h.move(true)
        h.move(false)
      } else if (change === 'project') {
        // The project-choice controller retires the old broker before a workbench remount.
        h.broker.retire()
        h.rerender(h.tree(beta))
      } else if (change === 'selection') {
        fireEvent.pointerDown(element)
        element.setSelectionRange(0, 1)
        fireEvent.select(element)
        element.setSelectionRange(oldStart, oldEnd)
        fireEvent.select(element)
      } else h.rebind()
      stale.click()
    })
    expect(h.apply).not.toHaveBeenCalled()
    expect(h.local()).toBe('old 😀')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    stale.click()
    expect(h.apply).not.toHaveBeenCalled()
    expect(h.dispatch).not.toHaveBeenCalled()
  },
)

test('no target and invalid selection do not create a preview even with a valid reply', async () => {
  const h = setup()
  h.snapshot()
  const element = await h.openSelection()
  element.setSelectionRange(0, 0)
  fireEvent.select(element)
  await h.user.click(previewButton())
  expect(screen.queryByRole('alertdialog')).toBeNull()
  await screen.findByText(h.labels.unavailable)
  const start = element.value.indexOf(replacement)
  element.setSelectionRange(start, start + replacement.length)
  fireEvent.select(element)
  h.unbind()
  await h.user.click(previewButton())
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(h.apply).not.toHaveBeenCalled()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('Russian reply selection and confirmation use translated labels and exact text', async () => {
  const h = setup('ru')
  h.snapshot()
  const { dialog } = await h.prepare()
  expect(h.labels.title).toMatch(/\p{Script=Cyrillic}/u)
  expect(within(dialog).getByRole('button', { name: h.labels.apply })).toBeTruthy()
  const next = within(dialog).getByRole('region', {
    name: h.labels.next.replace('{{count}}', String(replacement.length)),
  })
  expect(next.textContent).toBe(replacement)
  expect(h.apply).not.toHaveBeenCalled()
})

test('closing the reply selection retires a captured preview button in the same turn', async () => {
  const h = setup()
  h.snapshot()
  await h.openSelection()
  const stale = previewButton()
  act(() => {
    screen.getByRole('button', { name: h.labels.close }).click()
    stale.click()
  })
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(h.apply).not.toHaveBeenCalled()
  expect(h.local()).toBe('old 😀')
})
