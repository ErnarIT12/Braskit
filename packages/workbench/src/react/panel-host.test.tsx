// @vitest-environment jsdom
import { createI18n, resources } from '@braskit/i18n'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useEffect, type ReactElement } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, expect, test, vi, type Mock } from 'vitest'
import { z } from 'zod'
import { definePanel, type PanelProps } from '../panels.ts'
import { PanelHost, type PanelApiLike } from './PanelHost.tsx'
import { UnavailablePanel } from './UnavailablePanel.tsx'

afterEach(cleanup)

function fakeApi(id: string): PanelApiLike & { setTitle: Mock<(title: string) => void> } {
  return {
    id,
    title: undefined,
    setTitle: vi.fn<(title: string) => void>(),
    close: vi.fn(),
    updateParameters: vi.fn(),
    onWillFocus: () => ({ dispose() {} }),
    location: { type: 'grid' },
    onDidLocationChange: () => ({ dispose() {} }),
    isVisible: true,
    onDidVisibilityChange: () => ({ dispose() {} }),
  }
}

function withI18n(ui: ReactElement): ReactElement {
  return <I18nextProvider i18n={createI18n('en')}>{ui}</I18nextProvider>
}

test('renders the registered component with parsed params, the panel id and a host api', () => {
  const seen: PanelProps<{ name: string }>[] = []
  const def = definePanel({
    type: 'hello',
    title: () => 'Hello',
    icon: () => null,
    params: z.object({ name: z.string().default('world') }),
    component: (props: PanelProps<{ name: string }>) => {
      seen.push(props)
      return <p>Hello {props.params.name}</p>
    },
  })

  render(withI18n(<PanelHost def={def} api={fakeApi('p1')} params={undefined} />))

  expect(screen.getByText('Hello world')).toBeTruthy()
  expect(seen[0]?.panelId).toBe('p1')
  expect(Object.keys(seen[0]?.api ?? {}).sort()).toEqual([
    'close',
    'panelVisibility',
    'setTitle',
    'updateParams',
    'windowLocation',
  ])
})

test('a panel that throws while rendering shows a fallback and leaves its neighbour alive', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  let broken = true
  const crashing = definePanel({
    type: 'crashing',
    title: () => 'Crashing',
    icon: () => null,
    params: z.object({}),
    component: () => {
      if (broken) throw new Error('boom')
      return <p>recovered</p>
    },
  })
  const steady = definePanel({
    type: 'steady',
    title: () => 'Steady',
    icon: () => null,
    params: z.object({}),
    component: () => <p>still here</p>,
  })
  render(
    withI18n(
      <>
        <PanelHost def={crashing} api={fakeApi('a')} params={undefined} />
        <PanelHost def={steady} api={fakeApi('b')} params={undefined} />
      </>,
    ),
  )

  expect(screen.getByText('Panel crashed')).toBeTruthy()
  expect(screen.getByText('still here')).toBeTruthy()

  broken = false
  fireEvent.click(screen.getByRole('button', { name: 'Reload panel' }))
  expect(screen.getByText('recovered')).toBeTruthy()
  expect(screen.queryByText('Panel crashed')).toBeNull()
  log.mockRestore()
})

function titledPanel(onMount?: (api: PanelProps<object>['api']) => void) {
  return definePanel({
    type: 'titled',
    title: (t) => t('common.close'),
    icon: () => null,
    params: z.object({}),
    component: ({ api }: PanelProps<object>) => {
      useEffect(() => onMount?.(api), [api])
      return null
    },
  })
}

test('sets the tab title when mounted and again when the language changes', async () => {
  const i18n = createI18n('en')
  const api = fakeApi('t1')
  render(
    <I18nextProvider i18n={i18n}>
      <PanelHost def={titledPanel()} api={api} params={undefined} />
    </I18nextProvider>,
  )
  expect(api.setTitle).toHaveBeenLastCalledWith(resources.en.translation.common.close)

  await act(() => i18n.changeLanguage('ru'))
  expect(api.setTitle).toHaveBeenLastCalledWith(resources.ru.translation.common.close)
  expect(api.setTitle).toHaveBeenCalledTimes(2)
})

test('a panel that sets its own title keeps it when the language changes', async () => {
  const i18n = createI18n('en')
  const api = fakeApi('t2')
  render(
    <I18nextProvider i18n={i18n}>
      <PanelHost def={titledPanel((host) => host.setTitle('x'))} api={api} params={undefined} />
    </I18nextProvider>,
  )
  expect(api.setTitle).toHaveBeenCalledTimes(1)
  expect(api.setTitle).toHaveBeenLastCalledWith('x')

  await act(() => i18n.changeLanguage('ru'))
  expect(api.setTitle).toHaveBeenCalledTimes(1)
})

test('a placeholder names the original panel type, the reason and offers to close it', () => {
  const api = fakeApi('u1')
  render(
    withI18n(
      <UnavailablePanel
        api={api}
        params={{ originalType: 'terminal', reason: 'unknown_panel', originalParams: { id: 1 } }}
      />,
    ),
  )
  expect(screen.getByText('Panel unavailable')).toBeTruthy()
  expect(screen.getByText('terminal', { exact: false })).toBeTruthy()
  expect(screen.getByText(/no panel of type/)).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(api.close).toHaveBeenCalledTimes(1)
})

test('a placeholder with invalid params explains that the parameters cannot be read', () => {
  render(
    withI18n(
      <UnavailablePanel
        api={fakeApi('u2')}
        params={{ originalType: 'terminal', reason: 'invalid_params' }}
      />,
    ),
  )
  expect(screen.getByText(/cannot be read/)).toBeTruthy()
})

test('a placeholder whose own params are damaged still renders and can be closed', () => {
  render(withI18n(<UnavailablePanel api={fakeApi('u3')} params={'garbage'} />))
  expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()
})

test('the panel can take focus, and does when dockview moves focus to it', () => {
  let willFocus: Parameters<PanelApiLike['onWillFocus']>[0] | undefined
  const api: PanelApiLike = {
    ...fakeApi('p1'),
    onWillFocus(listener) {
      willFocus = listener
      return { dispose: () => void (willFocus = undefined) }
    },
  }
  const def = definePanel({
    type: 'hello',
    title: () => 'Hello',
    icon: () => null,
    params: z.object({}),
    component: () => <p>Hello</p>,
  })
  const { container, unmount } = render(withI18n(<PanelHost def={def} api={api} params={{}} />))
  const host = container.querySelector<HTMLElement>('[data-panel-type="hello"]')

  expect(host?.tabIndex).toBe(-1)
  expect(document.activeElement).not.toBe(host)
  act(() => willFocus?.({} as never))
  expect(document.activeElement).toBe(host)

  unmount()
  expect(willFocus).toBeUndefined()
})

test('provides the Dockview popup transition sequence and disposes its listener', () => {
  type Change = Parameters<PanelApiLike['onDidLocationChange']>[0]
  let listener: Change | undefined
  let location: PanelApiLike['location'] = { type: 'grid' }
  const dock: PanelApiLike = {
    ...fakeApi('p1'),
    get location() {
      return location
    },
    onDidLocationChange(callback) {
      listener = callback
      return { dispose: () => void (listener = undefined) }
    },
  }
  const changes = vi.fn()
  const def = definePanel({
    type: 'hello',
    title: () => 'Hello',
    icon: () => null,
    params: z.object({}),
    component: ({ api }) => {
      useEffect(() => api.windowLocation?.onChange(changes), [api])
      return <p>Hello</p>
    },
  })
  const { unmount } = render(withI18n(<PanelHost def={def} api={dock} params={{}} />))
  act(() => {
    location = { type: 'popout', getWindow: () => window }
    listener?.({ location })
    location = { type: 'grid' }
    listener?.({ location })
  })
  expect(changes.mock.calls).toEqual([[true], [false]])
  unmount()
  expect(listener).toBeUndefined()
})

test('passes actual panel visibility transitions independently of focus and disposes the listener', () => {
  type Change = Parameters<PanelApiLike['onDidVisibilityChange']>[0]
  let listener: Change | undefined
  let visible = true
  const seen: PanelProps<object>['api'][] = []
  const dock: PanelApiLike = {
    ...fakeApi('p1'),
    get isVisible() {
      return visible
    },
    onDidVisibilityChange(callback) {
      listener = callback
      return { dispose: () => void (listener = undefined) }
    },
  }
  const changes = vi.fn()
  const def = definePanel({
    type: 'hello',
    title: () => 'Hello',
    icon: () => null,
    params: z.object({}),
    component: ({ api }) => {
      seen.push(api)
      useEffect(() => api.panelVisibility?.onChange(changes), [api])
      return <p>Hello</p>
    },
  })
  const { unmount } = render(withI18n(<PanelHost def={def} api={dock} params={{}} />))
  expect(seen[0]?.panelVisibility?.isVisible()).toBe(true)
  act(() => {
    visible = false
    listener?.({ isVisible: false })
    expect(seen[0]?.panelVisibility?.isVisible()).toBe(false)
    visible = true
    listener?.({ isVisible: true })
  })
  expect(changes.mock.calls).toEqual([[false], [true]])
  expect(seen[0]?.panelVisibility?.isVisible()).toBe(true)
  unmount()
  expect(listener).toBeUndefined()
})
