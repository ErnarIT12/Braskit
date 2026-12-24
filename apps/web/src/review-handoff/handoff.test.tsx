import type { ClientSession, CollectionState } from '@braskit/client-core'
import {
  AgentSession,
  agentSessionsTopic,
  getReviewAvailability,
  readStagedWorktreeDiff,
  worktreesTopic,
  worktreeSupport,
  type Worktree,
  type AgentItem,
  type AgentLiveSnapshot,
} from '@braskit/contracts'
import { createI18n, resources } from '@braskit/i18n'
import type { PanelWindowLocation, PanelHostApi } from '@braskit/workbench'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { agentPanel } from '../panels/agent/AgentPanel.tsx'
import { stubDraftUrls } from '../panels/local-file/download-test-urls.ts'
import { localFilePanel } from '../panels/local-file/LocalFilePanel.tsx'
import { worktreesPanel } from '../panels/worktrees.tsx'
import { fakeProjectsSession, project, NOW } from '../panels/projects/fake-session.ts'
import { folderBridge } from '../panels/projects/render.tsx'
import { Connections } from '../panels/settings/Connections.tsx'
import { DraftMarkersContext } from '../project-switch/context.ts'
import { createDraftMarkers } from '../project-switch/drafts.ts'
import { ProjectSwitcher } from '../project-switch/ProjectSwitcher.tsx'
import { AppProviders, WorkbenchProjectContext } from '../providers.tsx'
import { createReviewHandoff, projectChoice } from './model.ts'
import { ReviewHandoffContext } from './scope.ts'

const alpha = '00000000-0000-4000-8000-000000000001'
const beta = '00000000-0000-4000-8000-000000000002'
const review = '00000000-0000-4000-8000-000000000003'
const selected = '  <b>α😀</b>\n selected  '
const original = 'prefix\r\n' + selected + 'suffix'
const strings = resources.en.translation.panel
const handoffText = strings.localFile.handoff
const localDraft = () =>
  screen.getByRole('textbox', { name: strings.localFile.draft }) as HTMLTextAreaElement
const reviewDraft = () =>
  screen.getByRole('textbox', { name: strings.agent.task }) as HTMLTextAreaElement
const prepare = () => screen.getByRole('button', { name: handoffText.prepare })
const dialog = () => screen.getByRole('alertdialog')
const confirm = () => within(dialog()).getByRole('button', { name: handoffText.confirm })
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function host() {
  let outside = false
  const listeners = new Set<(value: boolean) => void>()
  const location: PanelWindowLocation = {
    isPoppedOut: () => outside,
    onChange(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
  return {
    api: {
      setTitle() {},
      close() {},
      updateParams() {},
      windowLocation: location,
    } satisfies PanelHostApi,
    move(next: boolean) {
      outside = next
      for (const listener of listeners) listener(next)
    },
  }
}

const sessionRow = AgentSession.parse({
  id: review,
  projectId: alpha,
  provider: 'openai-review',
  status: 'idle',
  title: 'Existing review',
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

function setup(
  language: 'en' | 'ru' = 'en',
  initialTarget: 'one' | 'none' | 'two' | 'unknown' = 'one',
  settings = false,
  staged = false,
) {
  const inspection = { status: 'ok' as const, isGitRepo: staged, inspectedAt: NOW }
  const h = fakeProjectsSession([
    project(alpha, 'Alpha', { inspection }),
    project(beta, 'Beta', { inspection }),
  ])
  const worktree: Worktree = {
    id: '00000000-0000-4000-8000-000000000004',
    projectId: alpha,
    path: '/fixture/tree-a',
    gitDir: '/fixture/git-a',
  }
  const other: Worktree = {
    ...worktree,
    id: '00000000-0000-4000-8000-000000000005',
    path: '/fixture/tree-b',
    gitDir: '/fixture/git-b',
  }
  const worktrees = createStore<CollectionState<Worktree>>(() => ({
    status: 'ready',
    seq: 0,
    ids: [worktree.id, other.id],
    byId: { [worktree.id]: worktree, [other.id]: other },
  }))
  const read = vi.fn(async (): Promise<{ text: string }> => ({ text: original }))
  const pickFolder = vi.fn(async (): Promise<string | null> => null)
  const bridge = staged ? folderBridge(pickFolder) : undefined
  const i18n = createI18n(language)
  const target = host()
  const source = host()
  const duplicate = host()
  const sessions = createStore<CollectionState<AgentSession>>(() => ({
    status: 'ready',
    seq: 0,
    ids: [review],
    byId: { [review]: sessionRow },
  }))
  const call = vi.fn(async (def: { name: string }) => {
    if (def.name === worktreeSupport.name && staged) return { available: true }
    if (def.name === readStagedWorktreeDiff.name && staged) return read()
    if (def.name !== getReviewAvailability.name) throw new Error('Unexpected RPC')
    return { configured: true }
  })
  const subscribe = vi.fn(
    (
      _topic: unknown,
      _params: unknown,
      listener: {
        snapshot(value: { items: AgentItem[]; hasMore: boolean }): void
      },
    ) => {
      listener.snapshot({ items: [], hasMore: false })
      return () => {}
    },
  )
  const subscribeLive = vi.fn(
    (
      _topic: unknown,
      _params: unknown,
      listener: {
        snapshot(value: AgentLiveSnapshot): void
      },
    ) => {
      listener.snapshot({ turnId: null, blocks: [] })
      return () => {}
    },
  )
  const client = {
    ...h.session,
    collection: (topic: { name: string }) =>
      topic.name === agentSessionsTopic.name
        ? sessions
        : topic.name === worktreesTopic.name
          ? worktrees
          : h.store,
    rpc: { call, subscribe, subscribeLive },
  } as unknown as ClientSession
  const contexts = new Map(
    [alpha, beta].map(
      (id) =>
        [id, { markers: createDraftMarkers(), handoff: createReviewHandoff(id, client) }] as const,
    ),
  )
  const chosen = vi.fn()
  const Local = staged ? worktreesPanel.component : localFilePanel.component
  const Agent = agentPanel.component
  function tree(id: string, mode: typeof initialTarget = 'one') {
    const context = contexts.get(id)!
    return (
      <AppProviders session={client} i18n={i18n} bridge={bridge}>
        <ProjectSwitcher
          client={client}
          value={id}
          markers={context.markers}
          choose={projectChoice(context.handoff, chosen)}
        />
        {settings && <Connections location={target.api.windowLocation} />}
        <WorkbenchProjectContext value={id}>
          <DraftMarkersContext value={context.markers}>
            <ReviewHandoffContext value={context.handoff}>
              <div key={'panels-' + id}>
                <Local api={source.api} params={{}} panelId="local-file" />
                {mode !== 'none' && (
                  <Agent
                    api={
                      mode === 'unknown'
                        ? { setTitle() {}, close() {}, updateParams() {} }
                        : target.api
                    }
                    params={{}}
                    panelId="agent"
                  />
                )}
                {mode === 'two' && <Agent api={duplicate.api} params={{}} panelId="agent-other" />}
              </div>
            </ReviewHandoffContext>
          </DraftMarkersContext>
        </WorkbenchProjectContext>
      </AppProviders>
    )
  }
  const view = render(tree(alpha, initialTarget))
  return {
    ...h,
    ...view,
    target,
    source,
    contexts,
    chosen,
    call,
    subscribe,
    subscribeLive,
    sessions,
    worktree,
    other,
    worktrees,
    read,
    pickFolder,
    tree,
  }
}

const stagedText = strings.worktrees
function setupStaged() {
  return setup('en', 'one', false, true)
}
const loadedDiff = () =>
  screen.getByRole('textbox', { name: stagedText.snapshotText }) as HTMLTextAreaElement
const stagedPrepare = () => screen.getByRole('button', { name: stagedText.handoff.prepare })
const stagedPicker = () => screen.getByRole('combobox', { name: stagedText.selection })
const stagedRefresh = () => screen.getByRole('button', { name: stagedText.refresh })
async function loadStaged(h: ReturnType<typeof setupStaged>) {
  await waitFor(() => expect(stagedPicker()).toHaveProperty('disabled', false))
  await userEvent.selectOptions(stagedPicker(), h.worktree.id)
  await userEvent.click(stagedRefresh())
  await screen.findByRole('textbox', { name: stagedText.snapshotText })
}
function selectStaged() {
  const input = loadedDiff()
  const start = input.value.indexOf(selected)
  expect(start).toBeGreaterThanOrEqual(0)
  input.focus()
  input.setSelectionRange(start, start + selected.length)
  fireEvent.select(input)
}

test('loaded staged snapshot copies only confirmed displayed text into actual new Review, without a call', async () => {
  const h = setupStaged()
  await loadStaged(h)
  expect(loadedDiff().readOnly).toBe(true)
  expect(loadedDiff().value).toBe(original.replace(/\r\n/g, '\n'))
  expect(h.read).toHaveBeenCalledTimes(1)
  expect(h.call).toHaveBeenCalledTimes(3)
  const before = h.call.mock.calls.length
  const user = userEvent.setup()
  selectStaged()
  const input = loadedDiff()
  const offsets = [input.selectionStart, input.selectionEnd]
  stagedPrepare().focus()
  await user.keyboard('{Enter}')
  expect(within(dialog()).getByLabelText(stagedText.handoff.preview).textContent).toBe(selected)
  expect(dialog().textContent).not.toContain(h.worktree.path)
  expect(dialog().textContent).not.toContain('prefix')
  expect(document.activeElement).toBe(within(dialog()).getByRole('button', { name: 'Cancel' }))
  await user.keyboard('{Escape}')
  expect(reviewDraft().value).toBe('')
  selectStaged()
  await user.click(stagedPrepare())
  expect([input.selectionStart, input.selectionEnd]).toEqual(offsets)
  await user.click(within(dialog()).getByRole('button', { name: stagedText.handoff.confirm }))
  expect(reviewDraft().value).toBe(selected)
  expect(loadedDiff().value).toBe(original.replace(/\r\n/g, '\n'))
  expect(h.call).toHaveBeenCalledTimes(before)
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(h.contexts.get(alpha)!.markers.current()).not.toBeNull()
})

test.each(['project', 'tree', 'dock', 'connection'] as const)(
  'same-batch %s restoration retires a loaded staged snapshot before stale confirmation',
  async (event) => {
    const h = setupStaged()
    await loadStaged(h)
    selectStaged()
    await userEvent.click(stagedPrepare())
    const old = within(dialog()).getByRole('button', { name: stagedText.handoff.confirm })
    const row = h.store.getState().byId[alpha]!
    const trees = h.worktrees.getState()
    const link = h.connection.getState()
    act(() => {
      if (event === 'tree') {
        h.worktrees.setState({ ids: [h.other.id], byId: { [h.other.id]: h.other } })
        h.worktrees.setState(trees, true)
      } else if (event === 'project') {
        h.confirm({ remove: [alpha] })
        h.confirm({ upsert: [row] })
      } else if (event === 'dock') {
        h.source.move(true)
        h.source.move(false)
      } else {
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(link, true)
      }
      expect(old.isConnected).toBe(true)
      old.click()
    })
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.queryByTestId('worktree-diff')).toBeNull()
    expect(reviewDraft().value).toBe('')
    expect(h.dispatch).not.toHaveBeenCalled()
    expect(h.read).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(stagedRefresh()).toHaveProperty('disabled', false))
    await userEvent.click(stagedRefresh())
    expect(await screen.findByRole('textbox', { name: stagedText.snapshotText })).toBeTruthy()
    expect(h.read).toHaveBeenCalledTimes(2)
  },
)

test('late staged result after a same-ID reconnect cannot revive the old snapshot', async () => {
  const h = setupStaged()
  let finish!: (value: { text: string }) => void
  h.read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  await waitFor(() => expect(stagedPicker()).toHaveProperty('disabled', false))
  await userEvent.selectOptions(stagedPicker(), h.worktree.id)
  await userEvent.click(stagedRefresh())
  expect(h.read).toHaveBeenCalledTimes(1)
  const previous = h.connection.getState()
  await act(async () => {
    h.connection.setState({ status: 'connecting', attempt: 1 }, true)
    h.connection.setState(previous, true)
    finish({ text: 'old snapshot must not return' })
  })
  expect(screen.queryByTestId('worktree-diff')).toBeNull()
  expect(screen.queryByRole('button', { name: stagedText.handoff.prepare })).toBeNull()
  await waitFor(() => expect(stagedRefresh()).toHaveProperty('disabled', false))
  await userEvent.click(stagedRefresh())
  expect(loadedDiff().value).toBe(original.replace(/\r\n/g, '\n'))
  expect(h.read).toHaveBeenCalledTimes(2)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test.each([false, true])(
  'same-batch Refresh then Attach keeps the existing operation lock (dock changed: %s)',
  async (move) => {
    const h = setupStaged()
    let finish!: (value: { text: string }) => void
    h.read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    await waitFor(() => expect(stagedPicker()).toHaveProperty('disabled', false))
    await userEvent.selectOptions(stagedPicker(), h.worktree.id)
    const refresh = stagedRefresh()
    const attach = screen.getByRole('button', { name: stagedText.attach }) as HTMLButtonElement
    expect(refresh).toHaveProperty('disabled', false)
    expect(attach.disabled).toBe(false)
    act(() => {
      refresh.click()
      if (move) {
        h.source.move(true)
        h.source.move(false)
      }
      expect(attach.isConnected).toBe(true)
      expect(attach.disabled).toBe(false)
      attach.click()
    })
    expect(h.read).toHaveBeenCalledTimes(1)
    expect(h.pickFolder).not.toHaveBeenCalled()
    expect(h.dispatch).not.toHaveBeenCalled()
    expect(attach.disabled).toBe(true)
    await act(async () => finish({ text: original }))
    if (move) expect(screen.queryByTestId('worktree-diff')).toBeNull()
    else expect(loadedDiff().value).toBe(original.replace(/\r\n/g, '\n'))
    await waitFor(() => expect(attach.disabled).toBe(false))
    await userEvent.click(attach)
    expect(h.pickFolder).toHaveBeenCalledTimes(1)
    expect(h.dispatch).not.toHaveBeenCalled()
  },
)

async function upload(text = original) {
  const input = screen.getByLabelText(strings.localFile.choose)
  fireEvent.click(input)
  fireEvent.change(input, { target: { files: [new File([text], 'private-filename.txt')] } })
  await screen.findByTestId('local-file-name')
}

function select(text = selected) {
  const input = localDraft()
  const start = input.value.indexOf(text)
  expect(start).toBeGreaterThanOrEqual(0)
  input.focus()
  input.setSelectionRange(start, start + text.length)
  fireEvent.select(input)
}

test('explicit keyboard preview, Cancel and copy exactly once without any new RPC, then the draft guard works', async () => {
  const h = setup()
  await waitFor(() => expect(h.call).toHaveBeenCalledTimes(1))
  await upload()
  expect(h.contexts.get(alpha)!.markers.current()).toBeNull()
  const target = reviewDraft()
  const source = localDraft()
  select()
  const start = source.selectionStart
  const end = source.selectionEnd
  const user = userEvent.setup()
  const writeClipboard = vi.spyOn(navigator.clipboard, 'writeText')
  const readClipboard = vi.spyOn(navigator.clipboard, 'readText')
  const storageWrite = vi.spyOn(Storage.prototype, 'setItem')
  prepare().focus()
  await user.keyboard('{Enter}')
  expect(within(dialog()).getByLabelText(handoffText.preview).textContent).toBe(selected)
  expect(dialog().textContent).not.toContain('private-filename.txt')
  expect(dialog().textContent).not.toContain('prefix')
  expect(document.activeElement).toBe(within(dialog()).getByRole('button', { name: 'Cancel' }))
  expect(target.value).toBe('')
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(reviewDraft().value).toBe('')
  await waitFor(() => expect(document.activeElement).toBe(prepare()))
  select()
  await user.click(prepare())
  expect(source.value).toBe(original.replace(/\r\n/g, '\n'))
  expect([source.selectionStart, source.selectionEnd]).toEqual([start, end])
  const oldConfirm = confirm()
  await user.click(oldConfirm)
  fireEvent.click(oldConfirm)
  expect(reviewDraft().value).toBe(selected)
  expect(localDraft().value).toBe(original.replace(/\r\n/g, '\n'))
  expect(screen.getByText(handoffText.copied)).toBeTruthy()
  expect(h.contexts.get(alpha)!.markers.current()).not.toBeNull()
  fireEvent.change(screen.getByRole('combobox', { name: 'Workbench project' }), {
    target: { value: beta },
  })
  expect(screen.getByRole('alertdialog')).toBeTruthy()
  await user.click(screen.getByRole('button', { name: 'Stay here' }))
  expect(h.chosen).not.toHaveBeenCalled()
  expect(reviewDraft().value).toBe(selected)
  expect(h.call).toHaveBeenCalledTimes(1)
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(h.subscribe).not.toHaveBeenCalled()
  expect(h.subscribeLive).not.toHaveBeenCalled()
  expect(writeClipboard).not.toHaveBeenCalled()
  expect(readClipboard).not.toHaveBeenCalled()
  expect(storageWrite).not.toHaveBeenCalled()
})

test('CRLF and bare CR display as LF without losing the selection or changing the download', async () => {
  const h = setup()
  await waitFor(() => expect(h.call).toHaveBeenCalledTimes(1))
  const mixed = 'prefix\r\n' + selected.replace('\n', '\r') + 'suffix'
  const displayed = mixed.replace(/\r\n?/g, '\n')
  await upload(mixed)
  const source = localDraft()
  const target = reviewDraft()
  expect(source.value).toBe(displayed)
  expect(h.contexts.get(alpha)!.markers.current()).toBeNull()
  select()
  const start = source.selectionStart
  const end = source.selectionEnd
  expect(source.value.slice(start, end)).toBe(selected)
  fireEvent.click(prepare())
  expect(within(dialog()).getByLabelText(handoffText.preview).textContent).toBe(selected)
  expect(source.value).toBe(displayed)
  expect([source.selectionStart, source.selectionEnd]).toEqual([start, end])
  expect(h.contexts.get(alpha)!.markers.current()).toBeNull()
  fireEvent.click(confirm())
  expect(target.value).toBe(selected)
  expect(source.value).toBe(displayed)
  expect(screen.getByText(handoffText.copied)).toBeTruthy()

  // A read/copy of the displayed value must not alter original line endings in the actual draft.
  const { create, revoke } = stubDraftUrls()
  create.mockReturnValue('blob:braskit-handoff-test')
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  fireEvent.click(screen.getByRole('button', { name: strings.localFile.download }))
  expect(click).toHaveBeenCalledTimes(1)
  expect(create).toHaveBeenCalledTimes(1)
  const blob = create.mock.calls[0]![0] as Blob
  expect(await blob.text()).toBe(mixed)
  await waitFor(() => expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:braskit-handoff-test'))
  await waitFor(() => expect(h.call).toHaveBeenCalledTimes(1))
  expect(h.dispatch).not.toHaveBeenCalled()
})

test.each(['old confirmation', 'old prepare'] as const)(
  'a clean project choice retires %s while the outgoing DOM is still connected',
  async (attempt) => {
    const h = setup()
    await upload()
    select()
    const source = prepare()
    const target = reviewDraft()
    const picker = screen.getByRole('combobox', { name: 'Workbench project' })
    if (attempt === 'old confirmation') fireEvent.click(source)
    const old = attempt === 'old confirmation' ? confirm() : null
    // Keep the old project mounted deliberately until the new choice is committed by the owner.
    // Challenge it inside choose itself, before the caller has a chance to rerender or unmount.
    h.chosen.mockImplementationOnce(() => {
      expect(source.isConnected && target.isConnected).toBe(true)
      if (old) expect(old.isConnected).toBe(true)
      fireEvent.click(old ?? source)
    })
    fireEvent.change(picker, { target: { value: beta } })
    expect(h.chosen).toHaveBeenCalledExactlyOnceWith(beta)
    const late = screen.queryByRole('button', { name: handoffText.confirm })
    if (late) fireEvent.click(late)
    expect(late).toBeNull()
    expect(target.value).toBe('')
    expect(h.contexts.get(alpha)!.markers.current()).toBeNull()
    h.rerender(h.tree(beta))
    expect(reviewDraft().value).toBe('')
    expect(h.dispatch).not.toHaveBeenCalled()
  },
)

test('Stay keeps the handoff live; only an accepted Discard retires it', async () => {
  const h = setup()
  const context = h.contexts.get(alpha)!
  const retire = vi.spyOn(context.handoff, 'retire')
  const release = context.markers.hold()
  const picker = screen.getByRole('combobox', { name: 'Workbench project' })
  fireEvent.change(picker, { target: { value: beta } })
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Stay here' }))
  expect(h.chosen).not.toHaveBeenCalled()
  expect(retire).not.toHaveBeenCalled()
  await upload()
  select()
  fireEvent.click(prepare())
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }))
  expect(retire).not.toHaveBeenCalled()
  fireEvent.change(picker, { target: { value: beta } })
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Discard and switch' }))
  expect(h.chosen).toHaveBeenCalledExactlyOnceWith(beta)
  expect(retire).toHaveBeenCalledTimes(1)
  release()
  select()
  fireEvent.click(prepare())
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(reviewDraft().value).toBe('')
})

test('rejects an absent, unknown, duplicate, already occupied or inactive new Review destination without replay', async () => {
  const h = setup('en', 'none')
  await upload()
  select()
  fireEvent.click(prepare())
  expect(screen.getByText(handoffText.unavailable)).toBeTruthy()
  h.rerender(h.tree(alpha, 'one'))
  expect(reviewDraft().value).toBe('')
  h.rerender(h.tree(alpha, 'two'))
  select()
  fireEvent.click(prepare())
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(
    screen
      .getAllByRole('textbox', { name: strings.agent.task })
      .map((input) => (input as HTMLTextAreaElement).value),
  ).toEqual(['', ''])
  h.rerender(h.tree(alpha, 'unknown'))
  select()
  fireEvent.click(prepare())
  expect(screen.queryByRole('alertdialog')).toBeNull()
  h.rerender(h.tree(alpha))
  fireEvent.change(reviewDraft(), { target: { value: ' ' } })
  select()
  fireEvent.click(prepare())
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(reviewDraft().value).toBe(' ')
  fireEvent.change(reviewDraft(), { target: { value: '' } })
  fireEvent.click(screen.getByRole('button', { name: strings.activity.title }))
  select()
  fireEvent.click(prepare())
  expect(screen.queryByRole('alertdialog')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: strings.activity.title }))
  select()
  fireEvent.click(prepare())
  expect(dialog()).toBeTruthy()
  fireEvent.click(confirm())
  expect(reviewDraft().value).toBe(selected)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('an existing session and its unsent task are never handoff destinations, including after a stale confirmation', async () => {
  const h = setup()
  await upload()
  const picker = screen.getByRole('combobox', { name: strings.agent.session })
  select()
  fireEvent.click(prepare())
  const stale = confirm()
  // This is the actual existing session picker, not a loose selector for a new callback.
  fireEvent.change(picker, { target: { value: review } })
  fireEvent.click(stale)
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(reviewDraft().value).toBe('')
  await waitFor(() => expect(h.subscribe).toHaveBeenCalledTimes(1))
  fireEvent.change(reviewDraft(), { target: { value: 'Keep this existing session task' } })
  select()
  fireEvent.click(prepare())
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(reviewDraft().value).toBe('Keep this existing session task')
  fireEvent.change(picker, { target: { value: '' } })
  select()
  fireEvent.click(prepare())
  fireEvent.click(confirm())
  expect(reviewDraft().value).toBe(selected)
  fireEvent.change(picker, { target: { value: review } })
  expect(reviewDraft().value).toBe('Keep this existing session task')
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(h.call).toHaveBeenCalledTimes(1)
})

test('source change, target edit or dock round trip invalidate an old confirmation; next explicit copy works', async () => {
  const h = setup()
  await upload()
  const target = reviewDraft()
  const editor = localDraft()
  select()
  fireEvent.click(prepare())
  let stale = confirm()
  fireEvent.change(target, { target: { value: 'user task' } })
  fireEvent.click(stale)
  expect(reviewDraft().value).toBe('user task')
  expect(screen.queryByRole('alertdialog')).toBeNull()
  fireEvent.change(reviewDraft(), { target: { value: '' } })
  select()
  fireEvent.click(prepare())
  stale = confirm()
  act(() => {
    h.target.move(true)
    h.target.move(false)
    fireEvent.click(stale)
  })
  expect(reviewDraft().value).toBe('')
  expect(screen.queryByRole('alertdialog')).toBeNull()
  select()
  fireEvent.click(prepare())
  stale = confirm()
  editor.setSelectionRange(0, 1)
  fireEvent.select(editor)
  fireEvent.click(stale)
  expect(reviewDraft().value).toBe('')
  expect(screen.queryByRole('alertdialog')).toBeNull()
  select()
  fireEvent.click(prepare())
  stale = confirm()
  fireEvent.change(editor, { target: { value: 'replacement text' } })
  fireEvent.click(stale)
  expect(reviewDraft().value).toBe('')
  expect(screen.queryByRole('alertdialog')).toBeNull()
  select('replacement')
  fireEvent.click(prepare())
  fireEvent.click(confirm())
  expect(reviewDraft().value).toBe('replacement')
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('connection and registry changes invalidate preview even with synchronous restoration; project switch and absent target never consume old text', async () => {
  const h = setup()
  await upload()
  select()
  fireEvent.click(prepare())
  let stale = confirm()
  const link = h.connection.getState()
  act(() => {
    h.connection.setState({ status: 'connecting', attempt: 1 }, true)
    h.connection.setState(link, true)
    fireEvent.click(stale)
  })
  expect(reviewDraft().value).toBe('')
  expect(screen.queryByRole('alertdialog')).toBeNull()
  // Local File clears on a committed reconnect; choose again if needed.
  if (!screen.queryByRole('textbox', { name: strings.localFile.draft })) await upload()
  select()
  fireEvent.click(prepare())
  stale = confirm()
  const rows = h.store.getState()
  act(() => {
    h.store.setState({ ...rows, byId: { [beta]: rows.byId[beta]! }, ids: [beta] }, true)
    h.store.setState(rows, true)
    fireEvent.click(stale)
  })
  expect(reviewDraft().value).toBe('')
  expect(screen.queryByRole('alertdialog')).toBeNull()
  select()
  fireEvent.click(prepare())
  stale = confirm()
  h.rerender(h.tree(beta))
  fireEvent.click(stale)
  expect(reviewDraft().value).toBe('')
  expect(screen.queryByRole('alertdialog')).toBeNull()
  h.rerender(h.tree(alpha))
  expect(reviewDraft().value).toBe('')
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('localized confirmation and paused Review preserve a separate explicit Send', async () => {
  const h = setup('ru', 'one', true)
  const ru = resources.ru.translation.panel
  const input = screen.getByLabelText(ru.localFile.choose)
  fireEvent.click(input)
  fireEvent.change(input, {
    target: { files: [new File(['fixture \u0442\u0435\u043a\u0441\u0442'], 'source.txt')] },
  })
  const editor = (await screen.findByRole('textbox', {
    name: ru.localFile.draft,
  })) as HTMLTextAreaElement
  fireEvent.click(screen.getByRole('checkbox', { name: ru.settings.connections.pause }))
  editor.focus()
  editor.setSelectionRange(8, editor.value.length)
  fireEvent.select(editor)
  fireEvent.click(screen.getByRole('button', { name: ru.localFile.handoff.prepare }))
  expect(within(dialog()).getByLabelText(ru.localFile.handoff.preview).textContent).toBe(
    '\u0442\u0435\u043a\u0441\u0442',
  )
  fireEvent.click(within(dialog()).getByRole('button', { name: ru.localFile.handoff.confirm }))
  const target = screen.getByRole('textbox', { name: ru.agent.task }) as HTMLTextAreaElement
  expect(target.value).toBe('\u0442\u0435\u043a\u0441\u0442')
  expect((screen.getByRole('button', { name: ru.agent.send }) as HTMLButtonElement).disabled).toBe(
    true,
  )
  fireEvent.submit(target.form!)
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(screen.getByText(ru.localFile.handoff.copied)).toBeTruthy()
})

test('target edit during final readiness probe never overwrites the user draft', async () => {
  const h = setup()
  await upload()
  select()
  const draft = reviewDraft()
  fireEvent.click(prepare())
  const get = h.sessions.getState
  let probes = 0
  let reentered = false
  vi.spyOn(h.sessions, 'getState').mockImplementation(() => {
    const rows = get()
    if (++probes === 2) {
      reentered = true
      fireEvent.change(draft, { target: { value: 'Keep this user draft' } })
    }
    return rows
  })
  fireEvent.click(confirm())
  expect(reentered).toBe(true)
  expect(reviewDraft().value).toBe('Keep this user draft')
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(h.dispatch).not.toHaveBeenCalled()
})
