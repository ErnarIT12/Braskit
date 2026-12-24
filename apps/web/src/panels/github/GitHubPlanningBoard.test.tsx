import type { ClientSession } from '@braskit/client-core'
import type { BraskitBridge, GitHubReadRequest, GitHubReadResult } from '@braskit/contracts'
import { createI18n, resources } from '@braskit/i18n'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { ProjectSwitchContext } from '../../project-switch/use-project-switch.ts'
import { AppProviders, WorkbenchProjectContext } from '../../providers.tsx'
import { fakeProjectsSession } from '../projects/fake-session.ts'
import { folderBridge } from '../projects/render.tsx'
import { githubPanel } from './GitHubPanel.tsx'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
const alpha = '00000000-0000-4000-8000-000000000001'
const beta = '00000000-0000-4000-8000-000000000002'
const ready = (title: string, state: 'open' | 'closed' = 'open'): GitHubReadResult => ({
  kind: 'ready',
  items: [{ number: 1, title, state }],
  hasNext: false,
  capped: false,
})

function setup({
  language = 'en',
  proof = true,
}: { language?: 'en' | 'ru'; proof?: boolean } = {}) {
  const pageVisibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const base = fakeProjectsSession([])
  const rpc = vi.fn(async () => ({ configured: false }))
  const session = { ...base.session, rpc: { call: rpc } } as unknown as ClientSession
  const readPage = vi.fn(async (_request: GitHubReadRequest) => ready('Public issue fixture'))
  const clear = vi.fn(async () => {})
  const cancel = vi.fn(async (_requestId: string) => {})
  const bridge: BraskitBridge = {
    ...folderBridge(async () => null),
    github: { readPage, cancel, clear },
  }
  let outside = false,
    visible = true,
    routeAllowed = true
  const locations = new Set<(outside: boolean) => void>()
  const visibilityListeners = new Set<(visible: boolean) => void>()
  const location = {
    isPoppedOut: () => outside,
    onChange(listener: (outside: boolean) => void) {
      locations.add(listener)
      return () => void locations.delete(listener)
    },
  }
  const visibility = {
    isVisible: vi.fn(() => visible),
    onChange(listener: (visible: boolean) => void) {
      visibilityListeners.add(listener)
      return () => void visibilityListeners.delete(listener)
    },
  }
  function show(value: boolean) {
    visible = value
    for (const listener of visibilityListeners) listener(value)
  }
  function move(value: boolean) {
    outside = value
    for (const listener of locations) listener(value)
  }
  const Panel = githubPanel.component
  const i18n = createI18n(language)
  const tree = (projectId: string) => (
    <AppProviders session={session} bridge={bridge} i18n={i18n}>
      <ProjectSwitchContext
        value={{
          client: session,
          value: projectId,
          available: true,
          permitsScope: () => routeAllowed,
          cancelFrom() {},
          requestRow() {},
        }}
      >
        <WorkbenchProjectContext value={projectId}>
          <Panel
            params={{}}
            panelId="github"
            api={{
              setTitle() {},
              close() {},
              updateParams() {},
              windowLocation: location,
              ...(proof ? { panelVisibility: visibility } : {}),
            }}
          />
        </WorkbenchProjectContext>
      </ProjectSwitchContext>
    </AppProviders>
  )
  const view = render(tree(alpha))
  return {
    ...base,
    ...view,
    tree,
    readPage,
    cancel,
    clear,
    rpc,
    location,
    visibility,
    show,
    move,
    pageVisibility,
    visibilityListeners,
    locations,
    setRoute: (value: boolean) => {
      routeAllowed = value
    },
    user: userEvent.setup(),
  }
}

const shortlist = () => within(screen.getByRole('region', { name: 'Shortlist' }))
const board = () => within(shortlist().getByRole('region', { name: 'Local planning board' }))
const lane = (name: string) => within(board().getByRole('region', { name }))
const repository = () => screen.getByRole('textbox', { name: 'Public repository' })
const boardButton = () => shortlist().getByRole('button', { name: 'Planning board' })
const listButton = () => shortlist().getByRole('button', { name: 'List view' })
const stage = (kind = 'Issue') =>
  board().getByRole('combobox', {
    name: `Local stage for ${kind} fixture-org/example#1`,
  }) as HTMLSelectElement

async function pin(h: ReturnType<typeof setup>) {
  await h.user.type(repository(), 'fixture-org/example')
  await h.user.click(screen.getByRole('button', { name: 'Load page' }))
  await h.user.click(await screen.findByRole('button', { name: 'Add Issue #1 to shortlist' }))
}

test('planning lanes organize selected real snapshots independently of GitHub state, without another request', async () => {
  const h = setup()
  h.readPage
    .mockResolvedValueOnce(ready('Open issue fixture'))
    .mockResolvedValueOnce(ready('Closed pull fixture', 'closed'))
  await pin(h)
  await h.user.selectOptions(screen.getByRole('combobox', { name: 'List' }), 'pulls')
  await h.user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'closed')
  await h.user.click(screen.getByRole('button', { name: 'Load page' }))
  await h.user.click(
    await screen.findByRole('button', { name: 'Add Pull request #1 to shortlist' }),
  )
  const rpcCount = h.rpc.mock.calls.length
  expect(listButton().getAttribute('aria-pressed')).toBe('true')
  expect(shortlist().queryByRole('region', { name: 'Local planning board' })).toBeNull()
  boardButton().focus()
  await h.user.keyboard('{Enter}')
  expect(boardButton().getAttribute('aria-pressed')).toBe('true')
  expect(lane('To do').getAllByRole('listitem')).toHaveLength(2)
  expect(lane('In progress').queryByRole('listitem')).toBeNull()
  expect(lane('Done').queryByRole('listitem')).toBeNull()
  const first = stage()
  first.focus()
  await h.user.selectOptions(first, 'done')
  expect(document.activeElement).toBe(
    board().getByRole('heading', { name: 'Local planning board' }),
  )
  expect(lane('Done').getByText('Issue · State when added: Open')).toBeTruthy()
  expect(lane('Done').getByText('Open issue fixture')).toBeTruthy()
  await h.user.selectOptions(stage('Pull request'), 'doing')
  expect(lane('In progress').getByText('Pull request · State when added: Closed')).toBeTruthy()
  expect(lane('To do').queryByRole('listitem')).toBeNull()
  expect(shortlist().getByText('2 / 10 selected')).toBeTruthy()
  await h.user.click(listButton())
  expect(shortlist().getByText('Open issue fixture')).toBeTruthy()
  expect(shortlist().getByText('Closed pull fixture')).toBeTruthy()
  expect(shortlist().queryByRole('combobox')).toBeNull()
  await h.user.click(boardButton())
  expect(stage()).toHaveProperty('value', 'done')
  expect(stage('Pull request')).toHaveProperty('value', 'doing')
  await h.user.selectOptions(stage('Pull request'), 'todo')
  expect(lane('To do').getByText('Closed pull fixture')).toBeTruthy()
  await h.user.click(
    lane('Done').getByRole('button', { name: 'Remove Issue fixture-org/example#1 from shortlist' }),
  )
  expect(lane('Done').queryByRole('listitem')).toBeNull()
  expect(shortlist().getByText('1 / 10 selected')).toBeTruthy()
  await h.user.click(shortlist().getByRole('button', { name: 'Clear shortlist' }))
  expect(shortlist().getByText('0 / 10 selected')).toBeTruthy()
  expect(board().queryByRole('listitem')).toBeNull()
  expect(h.readPage).toHaveBeenCalledTimes(2)
  expect(h.clear).not.toHaveBeenCalled()
  expect(h.cancel).not.toHaveBeenCalled()
  expect(h.rpc).toHaveBeenCalledTimes(rpcCount)
})

test.each(['mode', 'dock visibility', 'page visibility', 'route'] as const)(
  'a reentrant %s change cannot authorize an obsolete same-turn planning selection',
  async (event) => {
    const h = setup()
    await pin(h)
    await h.user.click(boardButton())
    const old = stage()
    let reentered = false
    h.visibility.isVisible.mockImplementationOnce(() => {
      reentered = old.isConnected
      if (event === 'mode') fireEvent.click(listButton())
      else if (event === 'dock visibility') {
        h.show(false)
        h.show(true)
      } else if (event === 'page visibility') {
        h.pageVisibility.mockReturnValue('hidden')
        document.dispatchEvent(new Event('visibilitychange'))
        h.pageVisibility.mockReturnValue('visible')
        document.dispatchEvent(new Event('visibilitychange'))
      } else h.setRoute(false)
      return true
    })
    fireEvent.change(old, { target: { value: 'done' } })
    expect(reentered).toBe(true)
    if (event === 'mode') await h.user.click(boardButton())
    if (event === 'route') {
      h.setRoute(true)
      h.rerender(h.tree(alpha))
    }
    expect(lane('To do').getByText('Public issue fixture')).toBeTruthy()
    expect(lane('Done').queryByRole('listitem')).toBeNull()
    expect(stage()).toHaveProperty('value', 'todo')
    await h.user.selectOptions(stage(), 'doing')
    expect(lane('In progress').getByText('Public issue fixture')).toBeTruthy()
    expect(h.readPage).toHaveBeenCalledOnce()
    expect(h.clear).not.toHaveBeenCalled()
    expect(h.cancel).not.toHaveBeenCalled()
  },
)

test('ordinary hidden tabs keep the planning snapshot but cannot move cards until visible again', async () => {
  const h = setup()
  await pin(h)
  await h.user.click(boardButton())
  await h.user.selectOptions(stage(), 'doing')
  act(() => h.show(false))
  expect(stage()).toHaveProperty('disabled', true)
  fireEvent.change(stage(), { target: { value: 'done' } })
  expect(lane('In progress').getByText('Public issue fixture')).toBeTruthy()
  act(() => h.show(true))
  expect(boardButton().getAttribute('aria-pressed')).toBe('true')
  expect(stage()).toHaveProperty('value', 'doing')
  expect(stage()).toHaveProperty('disabled', false)
  await h.user.selectOptions(stage(), 'done')
  expect(lane('Done').getByText('Public issue fixture')).toBeTruthy()
  expect(h.readPage).toHaveBeenCalledOnce()
  h.unmount()
  expect(h.visibilityListeners.size).toBe(0)
  expect(h.locations.size).toBe(0)
})

test('the final connection identity probe cannot revive a planning grant retired during that probe', async () => {
  const h = setup()
  await pin(h)
  await h.user.click(boardButton())
  const old = stage()
  const getState = h.connection.getState
  let armed = false
  let probes = 0
  let reentered = false
  vi.spyOn(h.connection, 'getState').mockImplementation(() => {
    const connection = getState()
    if (armed && ++probes === 2) {
      armed = false
      reentered = old.isConnected
      // The actual connection is unchanged, but the host ABA retires this exact grant.
      h.show(false)
      h.show(true)
    }
    return connection
  })
  h.visibility.isVisible.mockImplementationOnce(() => {
    armed = true
    return true
  })
  fireEvent.change(old, { target: { value: 'done' } })
  expect(probes).toBe(2)
  expect(reentered).toBe(true)
  expect(old.isConnected).toBe(false)
  expect(lane('To do').getByText('Public issue fixture')).toBeTruthy()
  expect(lane('Done').queryByRole('listitem')).toBeNull()
  await h.user.selectOptions(stage(), 'done')
  expect(lane('Done').getByText('Public issue fixture')).toBeTruthy()
  expect(h.readPage).toHaveBeenCalledOnce()
  expect(h.clear).not.toHaveBeenCalled()
})

test.each(['dock visibility', 'page visibility', 'page hide/show'] as const)(
  'a committed %s roundtrip detaches old native board gestures without losing the plan',
  async (event) => {
    const h = setup()
    await pin(h)
    await h.user.click(boardButton())
    await h.user.selectOptions(stage(), 'doing')
    const oldStage = stage()
    const oldRemove = lane('In progress').getByRole('button', {
      name: 'Remove Issue fixture-org/example#1 from shortlist',
    })
    const oldClear = shortlist().getByRole('button', { name: 'Clear shortlist' })
    const formInput = repository()
    // An ordinary same-scope render must not remount current native controls or the query.
    h.rerender(h.tree(alpha))
    expect(stage()).toBe(oldStage)
    expect(shortlist().getByRole('button', { name: 'Clear shortlist' })).toBe(oldClear)
    act(() => {
      if (event === 'dock visibility') {
        h.show(false)
        h.show(true)
      } else if (event === 'page visibility') {
        h.pageVisibility.mockReturnValue('hidden')
        document.dispatchEvent(new Event('visibilitychange'))
        h.pageVisibility.mockReturnValue('visible')
        document.dispatchEvent(new Event('visibilitychange'))
      } else {
        window.dispatchEvent(new Event('pagehide'))
        window.dispatchEvent(new Event('pageshow'))
      }
    })
    expect(oldStage.isConnected).toBe(false)
    expect(oldRemove.isConnected).toBe(false)
    expect(oldClear.isConnected).toBe(false)
    expect(repository()).toBe(formInput)
    expect(boardButton().getAttribute('aria-pressed')).toBe('true')
    expect(stage()).not.toBe(oldStage)
    expect(stage()).toHaveProperty('value', 'doing')
    // Simulate a delayed event from the retired native nodes after the new view committed.
    fireEvent.change(oldStage, { target: { value: 'done' } })
    fireEvent.click(oldRemove)
    fireEvent.click(oldClear)
    expect(lane('In progress').getByText('Public issue fixture')).toBeTruthy()
    expect(lane('Done').queryByRole('listitem')).toBeNull()
    expect(shortlist().getByText('1 / 10 selected')).toBeTruthy()
    await h.user.selectOptions(stage(), 'done')
    expect(lane('Done').getByText('Issue · State when added: Open')).toBeTruthy()
    expect(h.readPage).toHaveBeenCalledOnce()
    expect(h.cancel).not.toHaveBeenCalled()
    expect(h.clear).not.toHaveBeenCalled()
  },
)

test.each(['repository', 'connection', 'detach', 'project'] as const)(
  'a %s change clears local stages and an old planning control cannot recreate a selected task',
  async (event) => {
    const h = setup()
    await pin(h)
    await h.user.click(boardButton())
    await h.user.selectOptions(stage(), 'done')
    const old = stage()
    act(() => {
      if (event === 'repository')
        fireEvent.change(repository(), { target: { value: 'fixture-org/another' } })
      else if (event === 'connection') {
        const link = h.connection.getState()
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(link, true)
      } else if (event === 'detach') {
        h.move(true)
        h.move(false)
      } else h.rerender(h.tree(beta))
      fireEvent.change(old, { target: { value: 'doing' } })
    })
    expect(shortlist().getByText('0 / 10 selected')).toBeTruthy()
    expect(shortlist().queryByText('Public issue fixture')).toBeNull()
    if (event === 'project') expect(listButton().getAttribute('aria-pressed')).toBe('true')
    else expect(board().queryByRole('listitem')).toBeNull()
    expect(h.readPage).toHaveBeenCalledOnce()
  },
)

test('a manual failed refresh retains the recorded plan only while public access remains unrevoked', async () => {
  const h = setup()
  await pin(h)
  await h.user.click(boardButton())
  await h.user.selectOptions(stage(), 'done')
  h.readPage.mockResolvedValueOnce({ kind: 'rateLimited' })
  await h.user.click(screen.getByRole('button', { name: 'Refresh page' }))
  await screen.findByText(resources.en.translation.panel.github.error.rateLimited)
  expect(lane('Done').getByText('Issue · State when added: Open')).toBeTruthy()
  h.readPage.mockResolvedValueOnce({ kind: 'notPublic' })
  await h.user.click(screen.getByRole('button', { name: 'Load page' }))
  await screen.findByText(resources.en.translation.panel.github.error.notPublic)
  expect(board().queryByRole('listitem')).toBeNull()
  expect(shortlist().getByText('0 / 10 selected')).toBeTruthy()
  expect(h.readPage).toHaveBeenCalledTimes(3)
})

test('missing host visibility proof permits the existing list, never stage moves', async () => {
  const h = setup({ proof: false })
  await pin(h)
  await h.user.click(boardButton())
  expect(stage()).toHaveProperty('disabled', true)
  fireEvent.change(stage(), { target: { value: 'done' } })
  expect(lane('To do').getByText('Public issue fixture')).toBeTruthy()
  expect(lane('Done').queryByRole('listitem')).toBeNull()
  expect(h.readPage).toHaveBeenCalledOnce()
})

test('Russian board stage controls, headings and recorded remote state are translated', async () => {
  const h = setup({ language: 'ru' })
  const { github } = resources.ru.translation.panel
  const copy = github.shortlist.board
  await h.user.type(screen.getByRole('textbox', { name: github.repository }), 'fixture-org/example')
  await h.user.click(screen.getByRole('button', { name: github.load }))
  await h.user.click(
    await screen.findByRole('button', {
      name: github.shortlist.addItem
        .replace('{{kind}}', github.shortlist.kind.issues)
        .replace('{{number}}', '1'),
    }),
  )
  await h.user.click(screen.getByRole('button', { name: copy.boardView }))
  const view = within(screen.getByRole('region', { name: copy.title }))
  await h.user.selectOptions(
    view.getByRole('combobox', {
      name: copy.move
        .replace('{{kind}}', github.shortlist.kind.issues)
        .replace('{{reference}}', 'fixture-org/example#1'),
    }),
    'done',
  )
  expect(
    within(view.getByRole('region', { name: copy.stage.done })).getByText(
      github.shortlist.kind.issues +
        ' · ' +
        github.shortlist.snapshotState.replace('{{state}}', github.state.open),
    ),
  ).toBeTruthy()
  expect(h.readPage).toHaveBeenCalledOnce()
  expect(h.clear).not.toHaveBeenCalled()
})
