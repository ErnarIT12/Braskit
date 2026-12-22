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
  const inProject = (scope: string | null) => (
    <AppProviders i18n={i18n} session={session} bridge={bridge}>
      <WorkbenchProjectContext value={scope}>
        <Panel
          params={{}}
          panelId="github"
          api={{ setTitle() {}, close() {}, updateParams() {}, windowLocation }}
        />
      </WorkbenchProjectContext>
    </AppProviders>
  )
  const view = render(inProject(null))
  return { ...base, readPage, cancel, clear, inProject, move, listeners, ...view }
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
