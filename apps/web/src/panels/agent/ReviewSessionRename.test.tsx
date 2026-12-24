import { RpcCallError, type ClientSession, type CollectionState } from '@braskit/client-core'
import {
  agentSessionsTopic,
  getReviewAvailability,
  renameReviewSession,
  type AgentSession,
  type RenameReviewSessionInput,
  type AgentItem,
  type AgentLiveSnapshot,
} from '@braskit/contracts'
import { createI18n, resources } from '@braskit/i18n'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { AppProviders, WorkbenchProjectContext } from '../../providers.tsx'
import { ProjectSwitchContext } from '../../project-switch/use-project-switch.ts'
import { DraftMarkersContext } from '../../project-switch/context.ts'
import { createDraftMarkers } from '../../project-switch/drafts.ts'
import { createReviewHandoff } from '../../review-handoff/model.ts'
import { ReviewHandoffContext } from '../../review-handoff/scope.ts'
import { fakeProjectsSession, project } from '../projects/fake-session.ts'
import {
  alpha,
  beta,
  sessionId,
  reviewSession,
  reviewRows,
  fixtureId,
} from './reply-replacement-test-fixture.ts'
import { agentPanel } from './AgentPanel.tsx'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
const secondId = fixtureId(900)
function setup({
  language = 'en',
  shared = false,
  readOnly = false,
  busy = false,
  proof = true,
}: {
  language?: 'en' | 'ru'
  shared?: boolean
  readOnly?: boolean
  busy?: boolean
  proof?: boolean
} = {}) {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const base = fakeProjectsSession([project(alpha, 'Alpha'), project(beta, 'Beta')])
  if (readOnly) {
    const link = base.connection.getState()
    if (link.status === 'open')
      base.connection.setState({ ...link, session: { ...link.session, scopes: ['read'] } }, true)
  }
  const initial = reviewSession({
    title: 'Original',
    ...(busy ? { status: 'running', activeTurnId: fixtureId(99) } : {}),
  })
  const other = reviewSession({ id: secondId, title: 'Original' })
  const sessions = createStore<CollectionState<AgentSession>>(() => ({
    status: 'ready',
    seq: 1,
    ids: [sessionId, secondId],
    byId: { [sessionId]: initial, [secondId]: other },
  }))
  const send = vi.fn(async (_input: RenameReviewSessionInput): Promise<unknown> => {
    throw new Error('Unexpected rename')
  })
  const call = vi.fn(async (method: { name: string }, input: unknown) => {
    if (method.name === getReviewAvailability.name) return { configured: true }
    if (method.name === renameReviewSession.name) return send(input as RenameReviewSessionInput)
    throw Error('Unexpected fixture RPC')
  })
  const subscribe = vi.fn(
    (
      _topic: unknown,
      _params: unknown,
      listener: { snapshot(value: { items: readonly AgentItem[]; hasMore: boolean }): void },
    ) => {
      listener.snapshot({ items: reviewRows(), hasMore: false })
      return () => {}
    },
  )
  const subscribeLive = vi.fn(
    (_topic: unknown, _params: unknown, listener: { snapshot(value: AgentLiveSnapshot): void }) => {
      listener.snapshot({ turnId: null, blocks: [] })
      return () => {}
    },
  )
  const dispatch = vi.fn(async () => {
    throw Error('Unexpected dispatch')
  })
  const client = {
    ...base.session,
    collection: (topic: { name: string }) =>
      topic.name === agentSessionsTopic.name ? sessions : base.store,
    rpc: { call, subscribe, subscribeLive },
    dispatch,
  } as unknown as ClientSession
  const broker = createReviewHandoff(alpha, client),
    markers = createDraftMarkers()
  let visible = true,
    outside = false,
    allowed = true
  const visListeners = new Set<(value: boolean) => void>(),
    dockListeners = new Set<(value: boolean) => void>()
  const visibility = {
    isVisible: () => visible,
    onChange(fn: (value: boolean) => void) {
      visListeners.add(fn)
      return () => void visListeners.delete(fn)
    },
  }
  const location = {
    isPoppedOut: () => outside,
    onChange(fn: (value: boolean) => void) {
      dockListeners.add(fn)
      return () => void dockListeners.delete(fn)
    },
  }
  const show = (next: boolean) => {
    visible = next
    for (const fn of visListeners) fn(next)
  }
  const move = (next: boolean) => {
    outside = next
    for (const fn of dockListeners) fn(next)
  }
  const Panel = agentPanel.component
  const i18n = createI18n(language)
  const view = render(
    <AppProviders session={client} i18n={i18n}>
      <ProjectSwitchContext
        value={{
          client,
          value: shared ? '' : alpha,
          available: true,
          permitsScope: () => allowed,
          cancelFrom() {},
          requestRow() {},
        }}
      >
        <WorkbenchProjectContext value={shared ? null : alpha}>
          <ReviewHandoffContext value={broker}>
            <DraftMarkersContext value={markers}>
              <Panel
                panelId="agent"
                params={{}}
                api={{
                  setTitle() {},
                  close() {},
                  updateParams() {},
                  windowLocation: location,
                  ...(proof ? { panelVisibility: visibility } : {}),
                }}
              />
            </DraftMarkersContext>
          </ReviewHandoffContext>
        </WorkbenchProjectContext>
      </ProjectSwitchContext>
    </AppProviders>,
  )
  function update(row: AgentSession) {
    sessions.setState((state) => ({
      ...state,
      seq: state.seq + 1,
      byId: { ...state.byId, [row.id]: row },
    }))
  }
  return {
    ...view,
    ...base,
    initial,
    other,
    sessions,
    send,
    call,
    subscribe,
    dispatch,
    show,
    move,
    update,
    deny() {
      allowed = false
    },
    visibility,
    user: userEvent.setup(),
  }
}
const picker = () => screen.getByRole('combobox', { name: 'Session' })
const composer = () =>
  screen.getByRole('textbox', {
    name: 'Paste text and describe what to review',
  }) as HTMLTextAreaElement
const rename = () => screen.getByRole('button', { name: 'Rename session' })
const nameInput = () => screen.getByRole('textbox', { name: 'Session name' }) as HTMLInputElement
const save = () => screen.getByRole('button', { name: 'Save name' }) as HTMLButtonElement
async function select(h: ReturnType<typeof setup>) {
  await h.user.selectOptions(picker(), sessionId)
}
async function editing(h: ReturnType<typeof setup>, name = 'Named review') {
  await h.user.click(rename())
  await h.user.clear(nameInput())
  await h.user.type(nameInput(), name)
}
test('rename saves exact current local metadata without changing the transcript or unsent draft', async () => {
  const h = setup()
  await select(h)
  await screen.findByText('Review this synthetic example.')
  const transcriptBefore = screen.getByRole('log').textContent
  await h.user.type(composer(), 'Unsent draft')
  const subscriptions = h.subscribe.mock.calls.length
  await h.user.click(rename())
  expect(nameInput().value).toBe('Original')
  expect(save().disabled).toBe(true)
  await h.user.clear(nameInput())
  await h.user.type(nameInput(), 'Cancelled')
  await h.user.click(screen.getByRole('button', { name: 'Cancel rename' }))
  expect(h.send).not.toHaveBeenCalled()
  await editing(h)
  let resolve!: (value: unknown) => void
  h.send.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r
      }),
  )
  await h.user.click(save())
  expect(h.send).toHaveBeenCalledExactlyOnceWith({
    projectId: alpha,
    sessionId,
    expectedTitle: 'Original',
    expectedTitleRevision: 0,
    title: 'Named review',
  })
  expect(screen.getAllByRole('option', { name: 'Original' })).toHaveLength(2)
  expect(composer().value).toBe('Unsent draft')
  act(() => h.update({ ...h.initial, title: 'Named review', titleRevision: 10 }))
  await act(async () =>
    resolve({ projectId: alpha, sessionId, title: 'Named review', position: 10 }),
  )
  expect(await screen.findByText('Session name saved.')).toBeTruthy()
  expect(picker()).toHaveProperty('value', sessionId)
  expect(screen.getByRole('option', { name: 'Named review' })).toBeTruthy()
  expect(composer().value).toBe('Unsent draft')
  expect(screen.getByRole('log').textContent).toBe(transcriptBefore)
  expect(h.subscribe.mock.calls.length).toBe(subscriptions)
  expect(h.dispatch).not.toHaveBeenCalled()
})
test.each(['row', 'selection', 'visibility', 'dock', 'route', 'reconnect'] as const)(
  'a stale local rename cannot save after %s retirement',
  async (event) => {
    const h = setup()
    await select(h)
    await editing(h)
    const old = save(),
      link = h.connection.getState()
    act(() => {
      if (event === 'row') {
        h.update({ ...h.initial, title: 'Different', titleRevision: 3 })
        h.update(h.initial)
      } else if (event === 'selection') {
        fireEvent.change(picker(), { target: { value: secondId } })
        fireEvent.change(picker(), { target: { value: sessionId } })
      } else if (event === 'visibility') {
        h.show(false)
        h.show(true)
      } else if (event === 'dock') {
        h.move(true)
        h.move(false)
      } else if (event === 'route') h.deny()
      else {
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(link, true)
      }
      old.click()
    })
    expect(h.send).not.toHaveBeenCalled()
    old.click()
    expect(h.send).not.toHaveBeenCalled()
    expect(h.dispatch).not.toHaveBeenCalled()
  },
)
test.each([{ readOnly: true }, { busy: true }, { proof: false }])(
  'unavailable review metadata scope cannot start rename',
  async (options) => {
    const h = setup(options)
    await select(h)
    expect(rename()).toHaveProperty('disabled', true)
    fireEvent.click(rename())
    expect(h.send).not.toHaveBeenCalled()
  },
)
test('shared workbench does not expose rename controls', async () => {
  const h = setup({ shared: true })
  await h.user.selectOptions(screen.getByRole('combobox', { name: 'Choose a project' }), alpha)
  await select(h)
  expect(screen.queryByRole('button', { name: 'Rename session' })).toBeNull()
  expect(h.send).not.toHaveBeenCalled()
})
test.each([
  [
    new RpcCallError('rejected', 'Synthetic conflict'),
    'The session name changed or the session is unavailable. Choose it again.',
  ],
  [
    new RpcCallError('unknown_method', 'Synthetic old server'),
    'Renaming is unavailable on this server.',
  ],
  [
    new RpcCallError('timeout', 'Synthetic lost acknowledgement'),
    'Rename not confirmed. Check the current name; no retry was sent.',
  ],
] as const)(
  'a failed rename reports only the safe outcome and never retries',
  async (error, notice) => {
    const h = setup()
    await select(h)
    await editing(h)
    h.send.mockRejectedValueOnce(error)
    await h.user.click(save())
    expect(await screen.findByText(notice)).toBeTruthy()
    expect(h.send).toHaveBeenCalledOnce()
    expect(screen.getAllByRole('option', { name: 'Original' })).toHaveLength(2)
    expect(h.dispatch).not.toHaveBeenCalled()
  },
)
test('a lost or mismatched acknowledgement is not applied optimistically', async () => {
  const h = setup()
  await select(h)
  await editing(h)
  let resolve!: (value: unknown) => void
  h.send.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r
      }),
  )
  await h.user.click(save())
  const link = h.connection.getState()
  act(() => {
    h.connection.setState({ status: 'connecting', attempt: 1 }, true)
    h.connection.setState(link, true)
  })
  await act(async () =>
    resolve({ projectId: alpha, sessionId, title: 'Named review', position: 10 }),
  )
  expect(
    await screen.findByText('Rename not confirmed. Check the current name; no retry was sent.'),
  ).toBeTruthy()
  expect(screen.getAllByRole('option', { name: 'Original' })).toHaveLength(2)
  expect(h.send).toHaveBeenCalledOnce()
})
test('a field accessor retiring the scope cannot submit a stale rename', async () => {
  const h = setup()
  await select(h)
  await editing(h)
  const field = nameInput(),
    own = Object.getOwnPropertyDescriptor(field, 'value')
  const original = own ?? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!
  let obtained = false
  Object.defineProperty(field, 'value', {
    configurable: true,
    enumerable: original.enumerable ?? false,
    get() {
      const text = original.get!.call(field) as string
      if (!obtained) {
        obtained = true
        h.show(false)
        h.show(true)
      }
      return text
    },
    set: original.set!,
  })
  try {
    fireEvent.click(save())
    expect(obtained).toBe(true)
    expect(h.send).not.toHaveBeenCalled()
  } finally {
    if (own) Object.defineProperty(field, 'value', own)
    else Reflect.deleteProperty(field, 'value')
  }
  expect(h.dispatch).not.toHaveBeenCalled()
})
test('a session picker value accessor detaching the project picker cannot rename', async () => {
  const h = setup()
  await select(h)
  await editing(h)
  const project = screen.getByRole('combobox', { name: 'Choose a project' })
  const session = picker() as HTMLSelectElement
  const parent = project.parentNode!
  const next = project.nextSibling
  const own = Object.getOwnPropertyDescriptor(session, 'value')
  const original = own ?? Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!
  let obtained = false
  Object.defineProperty(session, 'value', {
    configurable: true,
    enumerable: original.enumerable ?? false,
    get() {
      const value = original.get!.call(session) as string
      if (!obtained) {
        obtained = true
        project.remove()
      }
      return value
    },
    set: original.set!,
  })
  try {
    fireEvent.click(save())
    expect(obtained).toBe(true)
    expect(h.send).not.toHaveBeenCalled()
  } finally {
    if (own) Object.defineProperty(session, 'value', own)
    else Reflect.deleteProperty(session, 'value')
    parent.insertBefore(project, next)
  }
  expect(h.dispatch).not.toHaveBeenCalled()
})
test('localized rename uses the same strict contract', async () => {
  const h = setup({ language: 'ru' })
  const strings = resources.ru.translation.panel.agent
  await h.user.selectOptions(screen.getByRole('combobox', { name: strings.session }), sessionId)
  await h.user.click(screen.getByRole('button', { name: strings.rename.open }))
  expect(screen.getByRole('textbox', { name: strings.rename.name })).toHaveProperty(
    'value',
    'Original',
  )
  expect(h.send).not.toHaveBeenCalled()
})
