import type { ClientSession } from '@braskit/client-core'
import type { BraskitBridge, GitHubReadRequest, GitHubReadResult } from '@braskit/contracts'
import { createI18n, resources } from '@braskit/i18n'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { AppProviders, WorkbenchProjectContext } from '../../providers.tsx'
import { fakeProjectsSession } from '../projects/fake-session.ts'
import { folderBridge } from '../projects/render.tsx'
import { githubPanel } from './GitHubPanel.tsx'

afterEach(cleanup)

const ready = (title: string, hasNext = false): GitHubReadResult => ({
  kind: 'ready',
  items: [{ number: 1, title, state: 'open' }],
  hasNext,
  capped: false,
})

function setup(language: 'en' | 'ru' = 'en', desktop = true) {
  const base = fakeProjectsSession([])
  const session = {
    ...base.session,
    rpc: { call: vi.fn(async () => ({ configured: false })) },
  } as unknown as ClientSession
  const readPage = vi.fn(async (_request: GitHubReadRequest) =>
    ready('Literal <b>fixture</b> title', true),
  )
  const cancel = vi.fn(async (_requestId: string) => {})
  const clear = vi.fn(async () => {})
  const bridge: BraskitBridge | undefined = desktop
    ? { ...folderBridge(async () => null), github: { readPage, cancel, clear } }
    : undefined
  const Panel = githubPanel.component
  const i18n = createI18n(language)
  const listeners = new Set<(poppedOut: boolean) => void>()
  let poppedOut = false
  function move(outside: boolean) {
    poppedOut = outside
    for (const listener of listeners) listener(outside)
  }
  const windowLocation = {
    isPoppedOut: () => poppedOut,
    onChange(listener: (poppedOut: boolean) => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
  const inProject = (scope: string | null, currentBridge = bridge, host = windowLocation) => (
    <AppProviders i18n={i18n} session={session} bridge={currentBridge}>
      <WorkbenchProjectContext value={scope}>
        <Panel
          params={{}}
          panelId="github"
          api={{ setTitle() {}, close() {}, updateParams() {}, windowLocation: host }}
        />
      </WorkbenchProjectContext>
    </AppProviders>
  )
  const view = render(inProject(null))
  return {
    ...base,
    bridge,
    windowLocation,
    readPage,
    cancel,
    clear,
    inProject,
    move,
    listeners,
    ...view,
  }
}

const repository = () => screen.getByRole('textbox', { name: 'Public repository' })
const load = () => screen.getByRole('button', { name: 'Load page' })

test('only explicit load, page and refresh actions query the injected public bridge', async () => {
  const h = setup()
  const user = userEvent.setup()
  expect(h.readPage).not.toHaveBeenCalled()
  await user.type(repository(), 'fixture-org/example')
  await user.selectOptions(screen.getByRole('combobox', { name: 'List' }), 'pulls')
  await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'all')
  expect(h.readPage).not.toHaveBeenCalled()
  await user.click(load())
  expect(await screen.findByText('Literal <b>fixture</b> title')).toBeTruthy()
  expect(h.container.querySelector('b')).toBeNull()
  expect(screen.queryByRole('link')).toBeNull()
  expect(h.readPage.mock.calls[0]?.[0]).toMatchObject({
    repository: 'fixture-org/example',
    list: 'pulls',
    filter: 'all',
    page: 1,
    language: 'en',
  })
  await user.click(screen.getByRole('button', { name: 'Next page' }))
  expect(h.readPage.mock.calls[1]?.[0].page).toBe(2)
  await user.click(screen.getByRole('button', { name: 'Refresh page' }))
  expect(h.readPage.mock.calls[2]?.[0].page).toBe(2)
  await user.click(screen.getByRole('button', { name: 'Clear' }))
  expect(document.activeElement).toBe(repository())
  expect(screen.queryByText('Literal <b>fixture</b> title')).toBeNull()
  expect(h.readPage).toHaveBeenCalledTimes(3)
})

test('clear and project remount cancel the pending page and drop even a late reply', async () => {
  const h = setup()
  const user = userEvent.setup()
  const clear = Promise.withResolvers<GitHubReadResult>()
  h.readPage.mockReturnValueOnce(clear.promise)
  await user.type(repository(), 'fixture-org/example')
  await user.click(load())
  expect(screen.getByText('Loading GitHub results…')).toBeTruthy()
  await user.click(screen.getByRole('button', { name: 'Clear' }))
  expect(h.clear).toHaveBeenCalledTimes(1)
  await act(async () => clear.resolve(ready('Discarded first result')))
  expect(screen.queryByText('Discarded first result')).toBeNull()

  const move = Promise.withResolvers<GitHubReadResult>()
  h.readPage.mockReturnValueOnce(move.promise)
  await user.type(repository(), 'fixture-org/example')
  await user.click(load())
  h.rerender(h.inProject('00000000-0000-4000-8000-000000000001'))
  expect(h.clear).toHaveBeenCalledTimes(2)
  await act(async () => move.resolve(ready('Discarded second result')))
  expect((repository() as HTMLInputElement).value).toBe('')
  expect(screen.queryByText('Discarded second result')).toBeNull()
  expect(h.readPage).toHaveBeenCalledTimes(2)
})

test('localizes rate limits, offline and desktop-only states', async () => {
  const h = setup('ru')
  const labels = resources.ru.translation.panel.github
  expect(labels.error.rateLimited).toMatch(/\p{Script=Cyrillic}/u)
  h.readPage.mockResolvedValueOnce({ kind: 'rateLimited' })
  const user = userEvent.setup()
  await user.type(screen.getByRole('textbox', { name: labels.repository }), 'fixture-org/example')
  await user.click(screen.getByRole('button', { name: labels.load }))
  expect(await screen.findByText(labels.error.rateLimited)).toBeTruthy()
  act(() => h.connection.setState({ status: 'connecting', attempt: 1 }, true))
  expect(screen.getByText(labels.offline)).toBeTruthy()
  expect(screen.queryByText(labels.error.rateLimited)).toBeNull()
  expect(h.readPage).toHaveBeenCalledTimes(1)
  h.unmount()
  const web = setup('ru', false)
  expect(screen.getByText(labels.desktopOnly)).toBeTruthy()
  expect(web.readPage).not.toHaveBeenCalled()
})

test('a panel portalled into another document cannot invoke the opener bridge', () => {
  const h = setup()
  h.unmount()
  const frame = document.body.appendChild(document.createElement('iframe'))
  try {
    const popup = frame.contentDocument
    if (!popup?.defaultView || popup.defaultView === window) {
      throw new Error('Expected a separate fixture window')
    }
    const container = popup.body.appendChild(popup.createElement('div'))
    const view = render(h.inProject(null), { container })
    try {
      const panel = within(view.container)
      const input = panel.getByRole('textbox', { name: 'Public repository' })
      fireEvent.change(input, { target: { value: 'fixture-org/example' } })
      fireEvent.submit(input.closest('form')!)
      expect(panel.getByText('Focus the main Braskit window and try again.')).toBeTruthy()
      expect(h.readPage).not.toHaveBeenCalled()
      expect(h.clear).not.toHaveBeenCalled()
    } finally {
      view.unmount()
    }
  } finally {
    frame.remove()
  }
})

test('detaching and redocking clears approval and drops the pending result', async () => {
  const h = setup()
  const user = userEvent.setup()
  const pending = Promise.withResolvers<GitHubReadResult>()
  h.readPage.mockReturnValueOnce(pending.promise)
  await user.type(repository(), 'fixture-org/example')
  await user.click(load())
  expect(screen.getByText('Loading GitHub results…')).toBeTruthy()
  // The go/return can happen in one render batch, so a final document check alone is insufficient.
  act(() => {
    h.move(true)
    h.move(false)
  })
  expect(h.clear).toHaveBeenCalledTimes(1)
  expect((repository() as HTMLInputElement).value).toBe('fixture-org/example')
  await act(async () => pending.resolve(ready('Stale detached result')))
  expect(screen.queryByText('Stale detached result')).toBeNull()
  expect(h.readPage).toHaveBeenCalledTimes(1)
  await user.click(load())
  expect(h.readPage).toHaveBeenCalledTimes(2)
  expect(await screen.findByText('Literal <b>fixture</b> title')).toBeTruthy()

  act(() => h.move(true))
  expect(screen.queryByRole('button', { name: 'Load page' })).toBeNull()
  expect(screen.getByText('Focus the main Braskit window and try again.')).toBeTruthy()
  expect(h.clear).toHaveBeenCalledTimes(2)
  h.unmount()
  expect(h.listeners.size).toBe(0)
})

const shortlist = () => within(screen.getByRole('region', { name: 'Shortlist' }))
const addIssue = (number: number) =>
  screen.getByRole('button', { name: 'Add Issue #' + number + ' to shortlist' })

test('explicitly shortlists issues and pull requests across pages and filters without another read', async () => {
  const h = setup()
  const user = userEvent.setup()
  const fixture = (number: number, title: string, state: 'open' | 'closed' = 'open') => ({
    number,
    title,
    state,
  })
  h.readPage
    .mockResolvedValueOnce({
      kind: 'ready',
      items: [fixture(1, 'First issue'), fixture(2, 'Second issue')],
      hasNext: true,
      capped: false,
    })
    .mockResolvedValueOnce({
      kind: 'ready',
      items: [fixture(3, 'Paged issue')],
      hasNext: false,
      capped: false,
    })
    .mockResolvedValueOnce({
      kind: 'ready',
      items: [fixture(1, 'Closed pull request', 'closed')],
      hasNext: false,
      capped: false,
    })
  expect(shortlist().getByText('0 / 10 selected')).toBeTruthy()
  await user.type(repository(), 'Fixture-Org/Example')
  await user.click(load())
  const first = await screen.findByRole('button', { name: 'Add Issue #1 to shortlist' })
  first.focus()
  await user.keyboard('{Enter}')
  expect(screen.getByRole('button', { name: 'Issue #1 already in shortlist' })).toHaveProperty(
    'disabled',
    true,
  )
  expect(shortlist().getByText('First issue')).toBeTruthy()
  expect(shortlist().getByText('fixture-org/example#1')).toBeTruthy()
  expect(shortlist().getByText('Issue · State when added: Open')).toBeTruthy()
  expect(h.readPage).toHaveBeenCalledTimes(1)
  const stale = addIssue(2)
  act(() => {
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
    fireEvent.click(stale)
  })
  expect(await screen.findByText('Paged issue')).toBeTruthy()
  expect(shortlist().queryByText('Second issue')).toBeNull()
  await user.click(addIssue(3))
  expect(shortlist().getByText('2 / 10 selected')).toBeTruthy()
  await user.selectOptions(screen.getByRole('combobox', { name: 'List' }), 'pulls')
  await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'closed')
  expect(shortlist().getByText('First issue')).toBeTruthy()
  expect(shortlist().getByText('Paged issue')).toBeTruthy()
  expect(h.readPage).toHaveBeenCalledTimes(2)
  await user.click(load())
  await user.click(await screen.findByRole('button', { name: 'Add Pull request #1 to shortlist' }))
  expect(shortlist().getAllByText('fixture-org/example#1')).toHaveLength(2)
  expect(shortlist().getByText('Pull request · State when added: Closed')).toBeTruthy()
  expect(shortlist().getByText('3 / 10 selected')).toBeTruthy()
  expect(
    h.readPage.mock.calls.map(([request]) => [request.list, request.filter, request.page]),
  ).toEqual([
    ['issues', 'open', 1],
    ['issues', 'open', 2],
    ['pulls', 'closed', 1],
  ])
  expect(h.clear).not.toHaveBeenCalled()
  expect(shortlist().queryByRole('link')).toBeNull()
  const remove = shortlist().getByRole('button', {
    name: 'Remove Issue fixture-org/example#1 from shortlist',
  })
  remove.focus()
  await user.keyboard('{Enter}')
  expect(document.activeElement).toBe(shortlist().getByRole('heading', { name: 'Shortlist' }))
  expect(shortlist().queryByText('First issue')).toBeNull()
  expect(shortlist().getByText('Closed pull request')).toBeTruthy()
  await user.click(shortlist().getByRole('button', { name: 'Clear shortlist' }))
  expect(shortlist().getByText('0 / 10 selected')).toBeTruthy()
  expect(h.readPage).toHaveBeenCalledTimes(3)
  expect(h.clear).not.toHaveBeenCalled()
  expect(h.cancel).not.toHaveBeenCalled()
})

test('caps the working list at ten, prevents duplicate and over-limit clicks, then allows a replacement', async () => {
  const h = setup()
  const user = userEvent.setup()
  h.readPage
    .mockResolvedValueOnce({
      kind: 'ready',
      items: Array.from({ length: 10 }, (_, index) => ({
        number: index + 1,
        title: 'Issue ' + (index + 1),
        state: 'open' as const,
      })),
      hasNext: true,
      capped: false,
    })
    .mockResolvedValueOnce({
      kind: 'ready',
      items: [{ number: 11, title: 'Another issue', state: 'open' }],
      hasNext: false,
      capped: false,
    })
  await user.type(repository(), 'fixture-org/example')
  await user.click(load())
  await screen.findByRole('button', { name: 'Add Issue #1 to shortlist' })
  for (let number = 1; number <= 10; number++) await user.click(addIssue(number))
  expect(shortlist().getByText('10 / 10 selected')).toBeTruthy()
  expect(shortlist().getAllByRole('listitem')).toHaveLength(10)
  await user.click(screen.getByRole('button', { name: 'Next page' }))
  const over = await screen.findByRole('button', { name: 'Add Issue #11 to shortlist' })
  expect(over).toHaveProperty('disabled', true)
  await user.click(over)
  expect(shortlist().getAllByRole('listitem')).toHaveLength(10)
  await user.click(
    shortlist().getByRole('button', { name: 'Remove Issue fixture-org/example#1 from shortlist' }),
  )
  expect(over).toHaveProperty('disabled', false)
  await user.click(over)
  expect(shortlist().getByText('10 / 10 selected')).toBeTruthy()
  expect(shortlist().getByText('fixture-org/example#11')).toBeTruthy()
  expect(h.readPage).toHaveBeenCalledTimes(2)
})

test('clears the shortlist synchronously on repository edits, connection churn, redock, replacement bridge, and project change', async () => {
  const h = setup()
  const user = userEvent.setup()
  h.readPage.mockResolvedValue({
    kind: 'ready',
    items: [
      { number: 1, title: 'First issue', state: 'open' },
      { number: 2, title: 'Second issue', state: 'open' },
    ],
    hasNext: false,
    capped: false,
  })
  const fillAndPin = async (name?: string) => {
    if (name) {
      await user.clear(repository())
      await user.type(repository(), name)
    }
    await user.click(load())
    await user.click(await screen.findByRole('button', { name: 'Add Issue #1 to shortlist' }))
    expect(shortlist().getByText('1 / 10 selected')).toBeTruthy()
  }
  await fillAndPin('fixture-org/example')
  const old = addIssue(2)
  act(() => {
    fireEvent.change(repository(), { target: { value: 'fixture-org/another' } })
    fireEvent.click(old)
  })
  expect(shortlist().getByText('0 / 10 selected')).toBeTruthy()
  expect(h.readPage).toHaveBeenCalledTimes(1)
  await fillAndPin()
  const link = h.connection.getState()
  const beforeDisconnect = addIssue(2)
  act(() => {
    h.connection.setState({ status: 'connecting', attempt: 1 }, true)
    h.connection.setState(link, true)
    fireEvent.click(beforeDisconnect)
  })
  expect(shortlist().getByText('0 / 10 selected')).toBeTruthy()
  expect(h.readPage).toHaveBeenCalledTimes(2)
  await fillAndPin()
  const beforeMove = addIssue(2)
  act(() => {
    h.move(true)
    h.move(false)
    fireEvent.click(beforeMove)
  })
  expect(shortlist().getByText('0 / 10 selected')).toBeTruthy()
  expect(h.readPage).toHaveBeenCalledTimes(3)
  await fillAndPin()
  if (!h.bridge?.github) throw Error('Expected desktop fixture')
  const desktop = { ...h.bridge }
  h.rerender(h.inProject(null, desktop))
  expect(shortlist().getByText('0 / 10 selected')).toBeTruthy()
  expect(h.readPage).toHaveBeenCalledTimes(4)
  await fillAndPin()
  const bridge = { ...h.bridge, github: { ...h.bridge.github } }
  h.rerender(h.inProject(null, bridge))
  expect(shortlist().getByText('0 / 10 selected')).toBeTruthy()
  expect(h.readPage).toHaveBeenCalledTimes(5)
  await fillAndPin()
  h.rerender(h.inProject('00000000-0000-4000-8000-000000000001', bridge))
  expect(shortlist().getByText('0 / 10 selected')).toBeTruthy()
  expect((repository() as HTMLInputElement).value).toBe('')
  expect(h.readPage).toHaveBeenCalledTimes(6)
  h.unmount()
  expect(h.listeners.size).toBe(0)
})

test('keeps a truthful previous snapshot on a rate limit, but removes it when the repository is no longer public', async () => {
  const h = setup()
  const user = userEvent.setup()
  await user.type(repository(), 'fixture-org/example')
  await user.click(load())
  await user.click(await screen.findByRole('button', { name: 'Add Issue #1 to shortlist' }))
  h.readPage.mockResolvedValueOnce({ kind: 'rateLimited' })
  await user.click(screen.getByRole('button', { name: 'Refresh page' }))
  expect(
    await screen.findByText(resources.en.translation.panel.github.error.rateLimited),
  ).toBeTruthy()
  expect(shortlist().getByText('Issue · State when added: Open')).toBeTruthy()
  h.readPage.mockResolvedValueOnce({ kind: 'notPublic' })
  await user.click(load())
  expect(
    await screen.findByText(resources.en.translation.panel.github.error.notPublic),
  ).toBeTruthy()
  expect(shortlist().getByText('0 / 10 selected')).toBeTruthy()
  expect(h.readPage).toHaveBeenCalledTimes(3)
})

test('Russian shortlist supports keyboard, literal selectable text and no extra remote action', async () => {
  const h = setup('ru')
  const user = userEvent.setup()
  const { github } = resources.ru.translation.panel
  const copy = github.shortlist
  await user.type(screen.getByRole('textbox', { name: github.repository }), 'fixture-org/example')
  await user.click(screen.getByRole('button', { name: github.load }))
  const add = await screen.findByRole('button', {
    name: copy.addItem.replace('{{kind}}', copy.kind.issues).replace('{{number}}', '1'),
  })
  add.focus()
  await user.keyboard('{Enter}')
  const list = within(screen.getByRole('region', { name: copy.title }))
  expect(list.getByText('fixture-org/example#1').classList.contains('select-text')).toBe(true)
  expect(list.getByText('Literal <b>fixture</b> title')).toBeTruthy()
  expect(
    list.getByText(
      copy.kind.issues + ' · ' + copy.snapshotState.replace('{{state}}', github.state.open),
    ),
  ).toBeTruthy()
  expect(list.queryByRole('link')).toBeNull()
  expect(h.container.querySelector('b')).toBeNull()
  expect(h.readPage).toHaveBeenCalledTimes(1)
  const clear = list.getByRole('button', { name: copy.clear })
  clear.focus()
  await user.keyboard(' ')
  expect(list.getByText(copy.empty)).toBeTruthy()
  expect(h.readPage).toHaveBeenCalledTimes(1)
  expect(h.clear).not.toHaveBeenCalled()
})

test.each(['repository', 'list', 'filter', 'clear', 'dock', 'connection'] as const)(
  'a %s change retires results and obsolete handlers before a fresh explicit load',
  async (change) => {
    const h = setup()
    const user = userEvent.setup()
    h.readPage.mockResolvedValueOnce(ready('Old visible page', true)).mockResolvedValueOnce({
      kind: 'ready',
      items: [
        { number: 1, title: 'Fresh explicit page', state: change === 'filter' ? 'closed' : 'open' },
      ],
      hasNext: false,
      capped: false,
    })
    await user.type(repository(), 'fixture-org/example')
    await user.click(load())
    await screen.findByText('Old visible page')
    const form = repository().closest('form')
    if (!form) throw Error('Expected live GitHub query form')
    const next = screen.getByRole('button', { name: 'Next page' })
    const previous = screen.getByRole('button', { name: 'Previous page' })
    const oldAdd = addIssue(1)
    const status = screen.getByRole('combobox', { name: 'Status' })
    act(() => {
      if (change === 'repository')
        fireEvent.change(repository(), { target: { value: 'fixture-org/another' } })
      else if (change === 'list')
        fireEvent.change(screen.getByRole('combobox', { name: 'List' }), {
          target: { value: 'pulls' },
        })
      else if (change === 'filter') fireEvent.change(status, { target: { value: 'closed' } })
      else if (change === 'clear') fireEvent.click(screen.getByRole('button', { name: /^Clear$/ }))
      else if (change === 'dock') {
        h.move(true)
        h.move(false)
      } else {
        const old = h.connection.getState()
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(old, true)
      }
      expect(form.isConnected).toBe(true)
      fireEvent.click(next)
      fireEvent.click(previous)
      // Controlled change events can commit a fresh render on the same form before act ends.
      // Only the non-change roundtrips below still exercise an obsolete connected submit.
      if (change === 'clear' || change === 'dock' || change === 'connection') fireEvent.submit(form)
      fireEvent.click(oldAdd)
    })
    expect(h.readPage).toHaveBeenCalledTimes(1)
    if (change === 'repository' || change === 'list' || change === 'filter') {
      expect(repository().closest('form')).toBe(form)
      expect(next.isConnected || previous.isConnected || oldAdd.isConnected).toBe(false)
    }
    expect(screen.queryByText('Old visible page')).toBeNull()
    expect(shortlist().getByText('0 / 10 selected')).toBeTruthy()
    if (change === 'clear') await user.type(repository(), 'fixture-org/another')
    await user.click(load())
    expect(await screen.findByText('Fresh explicit page')).toBeTruthy()
    expect(h.readPage).toHaveBeenCalledTimes(2)
    expect(h.readPage.mock.calls[1]?.[0]).toMatchObject({
      repository:
        change === 'repository' || change === 'clear'
          ? 'fixture-org/another'
          : 'fixture-org/example',
      list: change === 'list' ? 'pulls' : 'issues',
      filter: change === 'filter' ? 'closed' : 'open',
      page: 1,
    })
    const kind = change === 'list' ? 'Pull request' : 'Issue'
    await user.click(screen.getByRole('button', { name: 'Add ' + kind + ' #1 to shortlist' }))
    expect(shortlist().getByText('Fresh explicit page')).toBeTruthy()
    expect(shortlist().getByText('1 / 10 selected')).toBeTruthy()
    expect(h.readPage).toHaveBeenCalledTimes(2)
  },
)

test.each(['repository', 'list', 'filter'] as const)(
  'a %s edit refuses truly stale, still-connected handlers during bridge invalidation',
  async (change) => {
    const h = setup()
    const user = userEvent.setup()
    const pending = change === 'repository' ? null : Promise.withResolvers<GitHubReadResult>()
    if (pending) h.readPage.mockImplementationOnce(() => pending.promise)
    else h.readPage.mockResolvedValueOnce(ready('Obsolete response', true))
    await user.type(repository(), 'fixture-org/example')
    await user.click(load())
    if (!pending) await screen.findByText('Obsolete response')
    const form = repository().closest('form')
    if (!form) throw Error('Expected live query form')
    const list = screen.getByRole('combobox', { name: 'List' })
    const status = screen.getByRole('combobox', { name: 'Status' })
    const oldRequest = h.readPage.mock.calls[0]![0]
    const staleControl = change === 'filter' ? list : status
    const oldActions = pending
      ? []
      : [screen.getByRole('button', { name: 'Next page' }), addIssue(1)]
    const attempts: boolean[] = []
    // The panel retires its render lease and pending read before calling the bridge.
    // Re-enter synchronously inside that call, before the outer controlled event can commit.
    // The old form and select are intentionally still mounted; this is not a new live submit.
    const reenter = async () => {
      attempts.push(
        form.isConnected &&
          form.contains(staleControl) &&
          oldActions.every((button) => button.isConnected),
      )
      for (const button of oldActions) fireEvent.click(button)
      fireEvent.submit(form)
      fireEvent.change(staleControl, {
        target: { value: change === 'filter' ? 'pulls' : 'closed' },
      })
    }
    if (change === 'repository') h.clear.mockImplementationOnce(reenter)
    else h.cancel.mockImplementationOnce(reenter)
    act(() => {
      if (change === 'repository')
        fireEvent.change(repository(), { target: { value: 'fixture-org/another' } })
      else if (change === 'list') fireEvent.change(list, { target: { value: 'pulls' } })
      else fireEvent.change(status, { target: { value: 'closed' } })
    })
    expect(attempts).toEqual([true])
    expect(h.clear).toHaveBeenCalledTimes(change === 'repository' ? 1 : 0)
    if (change === 'repository') expect(h.cancel).not.toHaveBeenCalled()
    else expect(h.cancel).toHaveBeenCalledExactlyOnceWith(oldRequest.requestId)
    expect(h.readPage).toHaveBeenCalledTimes(1)
    expect(repository().closest('form')).toBe(form)
    if (pending) await act(async () => pending.resolve(ready('Obsolete response', true)))
    expect(screen.queryByText('Obsolete response')).toBeNull()
    expect(shortlist().getByText('0 / 10 selected')).toBeTruthy()
    expect(h.readPage).toHaveBeenCalledTimes(1)

    // The same DOM form now belongs to the fresh render. A real new click is legitimate.
    await user.click(load())
    expect(await screen.findByText('Literal <b>fixture</b> title')).toBeTruthy()
    expect(h.readPage).toHaveBeenCalledTimes(2)
    expect(h.readPage.mock.calls[1]?.[0]).toMatchObject({
      repository: change === 'repository' ? 'fixture-org/another' : 'fixture-org/example',
      list: change === 'list' ? 'pulls' : 'issues',
      filter: change === 'filter' ? 'closed' : 'open',
      page: 1,
    })
  },
)

test.each(['dock', 'connection'] as const)(
  'a %s roundtrip retires a still-connected idle form even when page and shortlist were already empty',
  async (change) => {
    const h = setup()
    const user = userEvent.setup()
    await user.type(repository(), 'fixture-org/example')
    const form = repository().closest('form')
    if (!form) throw Error('Expected live query form')
    act(() => {
      if (change === 'dock') {
        h.move(true)
        h.move(false)
      } else {
        const old = h.connection.getState()
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(old, true)
      }
      expect(form.isConnected).toBe(true)
      fireEvent.submit(form)
    })
    expect(h.readPage).not.toHaveBeenCalled()
    expect(h.clear).not.toHaveBeenCalled()
    expect(h.cancel).not.toHaveBeenCalled()
    await user.click(load())
    expect(await screen.findByText('Literal <b>fixture</b> title')).toBeTruthy()
    expect(h.readPage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        repository: 'fixture-org/example',
        list: 'issues',
        filter: 'open',
        page: 1,
      }),
    )
  },
)
