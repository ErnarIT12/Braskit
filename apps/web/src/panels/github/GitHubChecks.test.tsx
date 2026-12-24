import type { ClientSession } from '@braskit/client-core'
import type {
  BraskitBridge,
  GitHubReadRequest,
  GitHubReadResult,
  GitHubChecksRequest,
  GitHubChecksResult,
} from '@braskit/contracts'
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
const sha = 'a'.repeat(40)
const reported: GitHubChecksResult = {
  kind: 'ready',
  headSha: sha,
  total: 3,
  capped: false,
  items: [
    { id: 1, name: 'Build <b>', status: 'in_progress', conclusion: null },
    { id: 2, name: 'Test', status: 'completed', conclusion: 'failure' },
    { id: 3, name: 'Lint', status: 'completed', conclusion: 'neutral' },
  ],
}

function setup({
  language = 'en',
  proof = true,
  supportsChecks = true,
  eligible = true,
}: { language?: 'en' | 'ru'; proof?: boolean; supportsChecks?: boolean; eligible?: boolean } = {}) {
  const pageVisibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const base = fakeProjectsSession([])
  const rpc = vi.fn(async () => ({ configured: false }))
  const session = { ...base.session, rpc: { call: rpc } } as unknown as ClientSession
  const readPage = vi.fn(async (_request: GitHubReadRequest): Promise<GitHubReadResult> => ({
    kind: 'ready',
    items: [
      {
        number: 1,
        title: 'Public PR fixture',
        state: 'open',
        ...(eligible ? { checksAvailable: true as const } : {}),
      },
    ],
    hasNext: false,
    capped: false,
  }))
  const readChecks = vi.fn(
    async (_request: GitHubChecksRequest): Promise<GitHubChecksResult> => reported,
  )
  const clear = vi.fn(async () => {})
  const cancel = vi.fn(async (_requestId: string) => {})
  const bridge: BraskitBridge = {
    ...folderBridge(async () => null),
    github: { readPage, cancel, clear, ...(supportsChecks ? { readChecks } : {}) },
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
    readChecks,
    bridge,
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

const launch = () => screen.getByRole('button', { name: 'Check PR #1 head' })
const checkRegion = () => within(screen.getByRole('region', { name: 'PR #1 head checks' }))
async function loadPull(h: ReturnType<typeof setup>) {
  await h.user.type(
    screen.getByRole('textbox', { name: 'Public repository' }),
    'fixture-org/example',
  )
  await h.user.selectOptions(screen.getByRole('combobox', { name: 'List' }), 'pulls')
  await h.user.click(screen.getByRole('button', { name: 'Load page' }))
  await screen.findByText('Public PR fixture')
}
test('only a separate explicit check uses the current page ID and displays reported check states', async () => {
  const h = setup()
  expect(h.readChecks).not.toHaveBeenCalled()
  await loadPull(h)
  expect(h.readChecks).not.toHaveBeenCalled()
  const rpcCount = h.rpc.mock.calls.length
  await h.user.click(launch())
  expect(h.readChecks).toHaveBeenCalledExactlyOnceWith({
    requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    pageRequestId: h.readPage.mock.calls[0]![0].requestId,
    pullNumber: 1,
  })
  expect(await checkRegion().findByText('Build <b>')).toBeTruthy()
  expect(checkRegion().getByText('In progress')).toBeTruthy()
  expect(checkRegion().getByText('Completed · Failure')).toBeTruthy()
  expect(checkRegion().getByText('Completed · Neutral')).toBeTruthy()
  expect(checkRegion().getByText('Head ' + sha.slice(0, 12))).toBeTruthy()
  expect(checkRegion().queryByRole('link')).toBeNull()
  expect(screen.getByRole('region', { name: 'PR #1 head checks' }).querySelector('b')).toBeNull()
  expect(h.readPage).toHaveBeenCalledOnce()
  expect(h.rpc.mock.calls.length).toBe(rpcCount)
  expect(h.dispatch).not.toHaveBeenCalled()
  await h.user.click(checkRegion().getByRole('button', { name: 'Close head checks' }))
  expect(screen.queryByRole('region', { name: 'PR #1 head checks' })).toBeNull()
  expect(h.readChecks).toHaveBeenCalledOnce()
})
test.each([{ supportsChecks: false }, { eligible: false }])(
  'legacy and unverified rows never show a check control',
  async (options) => {
    const h = setup(options)
    await loadPull(h)
    expect(screen.queryByRole('button', { name: 'Check PR #1 head' })).toBeNull()
    expect(h.readChecks).not.toHaveBeenCalled()
  },
)
test('empty and malformed snapshots never imply overall CI success', async () => {
  const h = setup()
  await loadPull(h)
  h.readChecks.mockResolvedValueOnce({
    kind: 'ready',
    headSha: sha,
    total: 0,
    capped: false,
    items: [],
  })
  await h.user.click(launch())
  expect(await checkRegion().findByText('No check runs reported for this commit.')).toBeTruthy()
  expect(checkRegion().queryByText('Success', { exact: true })).toBeNull()
  h.readChecks.mockResolvedValueOnce({
    ...reported,
    items: [{ id: 1, name: 'PRIVATE fixture', status: 'invented', conclusion: null }],
  } as unknown as GitHubChecksResult)
  await h.user.click(launch())
  expect(await checkRegion().findByText('GitHub results could not be loaded safely.')).toBeTruthy()
  expect(screen.queryByText('PRIVATE fixture')).toBeNull()
  expect(h.readPage).toHaveBeenCalledOnce()
})
test('partial check-run snapshots truthfully show the number displayed', async () => {
  const h = setup()
  await loadPull(h)
  h.readChecks.mockResolvedValueOnce({
    kind: 'ready',
    headSha: sha,
    total: 11,
    capped: true,
    items: Array.from({ length: 10 }, (_, i) => ({
      id: i + 1,
      name: 'Check ' + (i + 1),
      status: 'completed',
      conclusion: 'success',
    })),
  })
  await h.user.click(launch())
  expect(await checkRegion().findByText('Showing 10 of 11 reported check runs.')).toBeTruthy()
  expect(checkRegion().getAllByRole('listitem')).toHaveLength(10)
  expect(h.readChecks).toHaveBeenCalledOnce()
})
test.each(['hide', 'query', 'connection', 'dock', 'clear', 'pagehide', 'blur', 'project'] as const)(
  'retired check ignores late response and cancels exact attempt: %s',
  async (event) => {
    const h = setup()
    await loadPull(h)
    let resolve!: (result: GitHubChecksResult) => void
    h.readChecks.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r
        }),
    )
    const old = launch(),
      link = h.connection.getState()
    await h.user.click(old)
    expect(h.readChecks).toHaveBeenCalledOnce()
    const id = h.readChecks.mock.calls[0]![0].requestId
    act(() => {
      if (event === 'hide') {
        h.show(false)
        h.show(true)
      } else if (event === 'query')
        fireEvent.change(screen.getByRole('combobox', { name: 'Status' }), {
          target: { value: 'all' },
        })
      else if (event === 'connection') {
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(link, true)
      } else if (event === 'dock') {
        h.move(true)
        h.move(false)
      } else if (event === 'project') h.rerender(h.tree(beta))
      else if (event === 'clear') screen.getByRole('button', { name: 'Clear', exact: true }).click()
      else if (event === 'pagehide') {
        window.dispatchEvent(new Event('pagehide'))
        window.dispatchEvent(new Event('pageshow'))
      } else {
        window.dispatchEvent(new Event('blur'))
        window.dispatchEvent(new Event('focus'))
      }
      old.click()
    })
    expect(screen.queryByRole('region', { name: 'PR #1 head checks' })).toBeNull()
    expect(h.cancel).toHaveBeenCalledWith(id)
    await act(async () => resolve(reported))
    expect(screen.queryByText('Build <b>')).toBeNull()
    expect(h.readChecks).toHaveBeenCalledOnce()
    if (event === 'hide' || event === 'pagehide' || event === 'blur') {
      const fresh = launch()
      expect(fresh).not.toBe(old)
      await h.user.click(fresh)
      expect(await checkRegion().findByText('Build <b>')).toBeTruthy()
      expect(h.readChecks).toHaveBeenCalledTimes(2)
    }
  },
)
test('changed head blocks the old listing until explicit refresh', async () => {
  const h = setup()
  await loadPull(h)
  h.readChecks.mockResolvedValueOnce({ kind: 'staleHead' })
  await h.user.click(launch())
  expect(
    await checkRegion().findByText('The listed pull request head changed. Refresh the page.'),
  ).toBeTruthy()
  expect(launch()).toHaveProperty('disabled', true)
  await h.user.click(screen.getByRole('button', { name: 'Refresh page' }))
  await h.user.click(launch())
  expect(await checkRegion().findByText('Build <b>')).toBeTruthy()
  expect(h.readPage).toHaveBeenCalledTimes(2)
  expect(h.readChecks).toHaveBeenCalledTimes(2)
})
test('repository no longer verified as public clears selected snapshots and approval', async () => {
  const h = setup()
  await loadPull(h)
  await h.user.click(screen.getByRole('button', { name: 'Add Pull request #1 to shortlist' }))
  h.readChecks.mockResolvedValueOnce({ kind: 'notPublic' })
  await h.user.click(launch())
  expect(await screen.findByText('Could not verify a public repository at that name.')).toBeTruthy()
  expect(screen.queryByText('Public PR fixture')).toBeNull()
  expect(screen.queryByRole('region', { name: 'PR #1 head checks' })).toBeNull()
  expect(h.clear).toHaveBeenCalled()
})

test('the check controls and status labels are localized', async () => {
  const h = setup({ language: 'ru' }),
    strings = resources.ru.translation.panel.github
  await h.user.type(
    screen.getByRole('textbox', { name: strings.repository }),
    'fixture-org/example',
  )
  await h.user.selectOptions(screen.getByRole('combobox', { name: strings.list }), 'pulls')
  await h.user.click(screen.getByRole('button', { name: strings.load }))
  await h.user.click(
    await screen.findByRole('button', { name: strings.checks.open.replace('{{number}}', '1') }),
  )
  const region = within(
    screen.getByRole('region', { name: strings.checks.title.replace('{{number}}', '1') }),
  )
  expect(await region.findByText(strings.checks.status.in_progress)).toBeTruthy()
  expect(h.readChecks).toHaveBeenCalledOnce()
})

test('a retired method accessor cannot start the previously selected check', async () => {
  const h = setup()
  await loadPull(h)
  const source = launch(),
    capability = h.bridge.github!
  const original = Object.getOwnPropertyDescriptor(capability, 'readChecks')!
  let obtained = 0
  Object.defineProperty(capability, 'readChecks', {
    configurable: true,
    get() {
      obtained++
      h.show(false)
      h.show(true)
      return h.readChecks
    },
  })
  try {
    fireEvent.click(source)
    expect(obtained).toBe(1)
    expect(h.readChecks).not.toHaveBeenCalled()
    expect(screen.queryByRole('region', { name: 'PR #1 head checks' })).toBeNull()
  } finally {
    Object.defineProperty(capability, 'readChecks', original)
  }
  expect(launch()).not.toBe(source)
  await h.user.click(launch())
  expect(await checkRegion().findByText('Build <b>')).toBeTruthy()
  expect(h.readChecks).toHaveBeenCalledOnce()
})
test('the captured method is called without reading a second callable accessor', async () => {
  const h = setup()
  await loadPull(h)
  let obtained = false
  Object.defineProperty(h.readChecks, 'call', {
    configurable: true,
    get() {
      obtained = true
      h.show(false)
      h.show(true)
      return Function.prototype.call
    },
  })
  try {
    await h.user.click(launch())
    expect(obtained).toBe(false)
    expect(h.readChecks).toHaveBeenCalledOnce()
    expect(await checkRegion().findByText('Build <b>')).toBeTruthy()
  } finally {
    Reflect.deleteProperty(h.readChecks, 'call')
  }
})
test('a panel without visible authority cannot read head checks', async () => {
  const h = setup({ proof: false })
  await loadPull(h)
  expect(launch()).toHaveProperty('disabled', true)
  fireEvent.click(launch())
  expect(h.readChecks).not.toHaveBeenCalled()
})
test('retiring project route before a click blocks the check without another read', async () => {
  const h = setup()
  await loadPull(h)
  h.setRoute(false)
  fireEvent.click(launch())
  expect(h.readChecks).not.toHaveBeenCalled()
})
