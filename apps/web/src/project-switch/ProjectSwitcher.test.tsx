import { createI18n, resources } from '@braskit/i18n'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { useContext, useLayoutEffect, useRef, useState } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeProjectsSession, project } from '../panels/projects/fake-session.ts'
import { createDraftMarkers } from './drafts.ts'
import { ProjectSwitcher } from './ProjectSwitcher.tsx'
import { ProjectSwitchContext } from './use-project-switch.ts'
import type { PanelWindowLocation } from '@braskit/workbench'
import { AppProviders } from '../providers.tsx'
import { projectsPanel } from '../panels/projects/index.ts'
import { folderBridge } from '../panels/projects/render.tsx'
import { createReviewHandoff, projectChoice } from '../review-handoff/model.ts'

afterEach(cleanup)
const a = project('00000000-0000-4000-8000-000000000001', 'Alpha')
const b = project('00000000-0000-4000-8000-000000000002', 'Beta')

function setup(language: 'en' | 'ru' = 'en') {
  const model = fakeProjectsSession([a, b])
  const markers = createDraftMarkers()
  const chosen = vi.fn()
  function Harness() {
    const [value, set] = useState(a.id)
    return (
      <ProjectSwitcher
        client={model.session}
        value={value}
        markers={markers}
        choose={(id) => {
          chosen(id)
          set(id)
        }}
      />
    )
  }
  render(
    <I18nextProvider i18n={createI18n(language)}>
      <Harness />
    </I18nextProvider>,
  )
  const labels = resources[language].translation.shell.projectLayout
  const picker = screen.getByRole('combobox', { name: labels.label }) as HTMLSelectElement
  return { ...model, markers, chosen, labels, picker, user: userEvent.setup() }
}

function setupRows(
  options: {
    language?: 'en' | 'ru'
    shared?: boolean
    duplicate?: boolean
    unknownDock?: boolean
  } = {},
) {
  const language = options.language ?? 'en'
  const beta = options.duplicate ? { ...b, name: a.name } : b
  const model = fakeProjectsSession([a, beta])
  const markers = createDraftMarkers()
  const handoff = createReviewHandoff(a.id, model.session)
  const chosen = vi.fn()
  let outside = false
  const listeners = new Set<(outside: boolean) => void>()
  const location: PanelWindowLocation = {
    isPoppedOut: () => outside,
    onChange(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
  const Panel = projectsPanel.component
  const labels = resources[language].translation
  function Harness() {
    const [value, setValue] = useState(options.shared ? '' : a.id)
    return (
      <ProjectSwitcher
        client={model.session}
        value={value}
        markers={markers}
        choose={projectChoice(value === a.id ? handoff : null, (id) => {
          chosen(id)
          setValue(id)
        })}
      >
        <Panel
          key={value}
          params={{}}
          panelId="projects"
          api={{
            setTitle() {},
            close() {},
            updateParams() {},
            ...(options.unknownDock ? {} : { windowLocation: location }),
          }}
        />
      </ProjectSwitcher>
    )
  }
  render(
    <AppProviders
      i18n={createI18n(language)}
      session={model.session}
      bridge={folderBridge(async () => null)}
    >
      <Harness />
    </AppProviders>,
  )
  function row(id: string) {
    const match = screen.getAllByTestId('project-row').find((el) => el.dataset.projectId === id)
    if (!match) throw Error('Missing expected project row')
    return within(match)
  }
  return {
    ...model,
    markers,
    handoff,
    chosen,
    labels,
    user: userEvent.setup(),
    picker: screen.getByRole('combobox', {
      name: labels.shell.projectLayout.label,
    }) as HTMLSelectElement,
    row,
    open(id: string) {
      const target = id === a.id ? a : beta
      const name = labels.panel.projects.openWorkbenchNamed
        .replace('{{name}}', target.name)
        .replace('{{path}}', target.path)
      return row(id).getByRole('button', { name }) as HTMLButtonElement
    },
    move(next: boolean) {
      outside = next
      for (const listener of listeners) listener(next)
    },
  }
}

test('row keyboard opens the exact duplicate-name project and marks the current workbench', async () => {
  const h = setupRows({ shared: true, duplicate: true })
  expect(h.row(a.id).queryByText(h.labels.panel.projects.currentWorkbench)).toBeNull()
  h.open(b.id).focus()
  await h.user.keyboard('{Enter}')
  expect(h.picker.value).toBe(b.id)
  expect(h.row(b.id).getByText(h.labels.panel.projects.currentWorkbench)).toBeTruthy()
  expect(h.row(a.id).queryByText(h.labels.panel.projects.currentWorkbench)).toBeNull()
  expect(document.activeElement).toBe(h.picker)
  await h.user.selectOptions(h.picker, '')
  expect(h.chosen.mock.calls).toEqual([[b.id], ['']])
  expect(h.dispatch).not.toHaveBeenCalled()
})

test.each(['en', 'ru'] as const)(
  'row and selector share the same discard guard (%s)',
  async (language) => {
    const h = setupRows({ language })
    const labels = h.labels.shell.projectLayout
    const release = h.markers.hold()
    await h.user.click(h.open(b.id))
    const warning = await screen.findByRole('alertdialog', { name: labels.switchTitle })
    expect(warning.textContent).toContain(b.name)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: labels.stay }))
    await h.user.keyboard('{Enter}')
    await waitFor(() => expect(document.activeElement).toBe(h.picker))
    expect(h.chosen).not.toHaveBeenCalled()
    expect(h.handoff.matches(a.id, h.session)).toBe(true)
    expect(h.markers.current()).not.toBeNull()
    await h.user.selectOptions(h.picker, b.id)
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1)
    await h.user.click(screen.getByRole('button', { name: labels.stay }))
    await waitFor(() => expect(document.activeElement).toBe(h.picker))
    await h.user.click(h.open(b.id))
    await h.user.click(screen.getByRole('button', { name: labels.discard }))
    expect(h.chosen.mock.calls).toEqual([[b.id]])
    expect(h.handoff.matches(a.id, h.session)).toBe(false)
    expect(h.row(b.id).getByText(h.labels.panel.projects.currentWorkbench)).toBeTruthy()
    expect(h.dispatch).not.toHaveBeenCalled()
    release()
  },
)

test.each(['remove', 'connection', 'dock'] as const)(
  'clean stale row gesture is retired during %s and restoration',
  async (event) => {
    const h = setupRows()
    const stale = h.open(b.id)
    const link = h.connection.getState()
    act(() => {
      if (event === 'remove') {
        h.confirm({ remove: [b.id] })
        h.confirm({ upsert: [b] })
      } else if (event === 'connection') {
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(link, true)
      } else {
        h.move(true)
        h.move(false)
      }
      expect(stale.isConnected).toBe(true)
      stale.click()
    })
    expect(h.chosen).not.toHaveBeenCalled()
    expect(h.picker.value).toBe(a.id)
    await h.user.click(h.open(b.id))
    expect(h.chosen.mock.calls).toEqual([[b.id]])
    expect(h.dispatch).not.toHaveBeenCalled()
  },
)

test('a pending row confirmation is retired by a popout round trip and a clean old row cannot choose twice', async () => {
  const h = setupRows({ shared: true })
  const release = h.markers.hold()
  await h.user.click(h.open(a.id))
  const discard = screen.getByRole('button', { name: h.labels.shell.projectLayout.discard })
  act(() => {
    h.move(true)
    h.move(false)
    discard.click()
  })
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(h.chosen).not.toHaveBeenCalled()
  release()
  const alpha = h.open(a.id)
  const beta = h.open(b.id)
  act(() => {
    alpha.click()
    beta.click()
  })
  expect(h.chosen.mock.calls).toEqual([[a.id]])
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('unknown dock cannot open a row; clean selector requires a live read connection', async () => {
  const h = setupRows({ unknownDock: true })
  expect(h.open(b.id).disabled).toBe(true)
  fireEvent.click(h.open(b.id))
  const link = h.connection.getState()
  if (link.status !== 'open') throw Error('Expected fixture connection')
  act(() =>
    h.connection.setState({ ...link, session: { ...link.session, scopes: ['write'] } }, true),
  )
  expect(h.picker.disabled).toBe(true)
  fireEvent.change(h.picker, { target: { value: b.id } })
  expect(h.chosen).not.toHaveBeenCalled()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('clean projects and Shared workbench switch immediately without commands', async () => {
  const h = setup()
  await h.user.selectOptions(h.picker, b.id)
  await h.user.selectOptions(h.picker, '')
  expect(h.chosen.mock.calls).toEqual([[b.id], ['']])
  expect(h.picker.value).toBe('')
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test.each(['en', 'ru'] as const)(
  'default Enter stays; only deliberate confirmation switches (%s)',
  async (lang) => {
    const h = setup(lang)
    const release = h.markers.hold()
    await h.user.selectOptions(h.picker, b.id)
    const dialog = await screen.findByRole('alertdialog', { name: h.labels.switchTitle })
    expect(dialog.textContent).toContain(b.name)
    expect(h.picker.value).toBe(a.id)
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: h.labels.stay })),
    )
    await h.user.keyboard('{Enter}')
    await waitFor(() => expect(document.activeElement).toBe(h.picker))
    expect(h.chosen).not.toHaveBeenCalled()
    await h.user.selectOptions(h.picker, '')
    expect(screen.getByRole('alertdialog').textContent).toContain(h.labels.shared)
    await h.user.click(screen.getByRole('button', { name: h.labels.discard }))
    expect(h.chosen.mock.calls).toEqual([['']])
    expect(h.dispatch).not.toHaveBeenCalled()
    release()
  },
)

test('a new edit while the warning is open requires a fresh confirmation', async () => {
  const h = setup()
  const release = h.markers.hold()
  await h.user.selectOptions(h.picker, b.id)
  const next = h.markers.hold()
  release()
  await h.user.click(screen.getByRole('button', { name: h.labels.discard }))
  expect(screen.getByRole('status').textContent).toBe(h.labels.switchChanged)
  expect(h.picker.value).toBe(a.id)
  expect(h.chosen).not.toHaveBeenCalled()
  await h.user.selectOptions(h.picker, b.id)
  await h.user.click(screen.getByRole('button', { name: h.labels.discard }))
  expect(h.chosen.mock.calls).toEqual([[b.id]])
  next()
})

test.each(['target removal', 'source removal', 'disconnect'] as const)(
  'a same-batch %s and restoration invalidates the open request',
  async (event) => {
    const h = setup()
    const release = h.markers.hold()
    await h.user.selectOptions(h.picker, b.id)
    const button = screen.getByRole('button', { name: h.labels.discard })
    const old = h.connection.getState()
    act(() => {
      if (event === 'disconnect') {
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(old, true)
      } else {
        const row = event === 'source removal' ? a : b
        h.confirm({ remove: [row.id] })
        h.confirm({ upsert: [row] })
      }
      fireEvent.click(button)
    })
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(h.chosen).not.toHaveBeenCalled()
    expect(h.picker.value).toBe(a.id)
    expect(h.dispatch).not.toHaveBeenCalled()
    release()
  },
)

const c = project('00000000-0000-4000-8000-000000000003', 'Gamma')
function reentrySetup() {
  const model = fakeProjectsSession([a, b, c]),
    markers = createDraftMarkers(),
    chosen = vi.fn()
  let next: (() => void) | null = null,
    gammaRequest: (() => void) | null = null
  const reentered = vi.fn()
  const betaLocation: PanelWindowLocation = {
    isPoppedOut() {
      const callback = next
      next = null
      if (callback) {
        reentered()
        callback()
      }
      return false
    },
    onChange: () => () => {},
  }
  const gammaProbe = vi.fn(() => false)
  const gammaLocation: PanelWindowLocation = { isPoppedOut: gammaProbe, onChange: () => () => {} }
  function Rows() {
    const route = useContext(ProjectSwitchContext),
      gamma = useRef<HTMLButtonElement>(null)
    useLayoutEffect(() => {
      const source = gamma.current
      gammaRequest =
        route && source ? () => route.requestRow(c, source, gammaLocation, () => true) : null
      return () => {
        gammaRequest = null
      }
    }, [route])
    return (
      <>
        <button
          type="button"
          onClick={(e) => route?.requestRow(b, e.currentTarget, betaLocation, () => true)}
        >
          Choose Beta fixture
        </button>
        <button
          type="button"
          ref={gamma}
          onClick={(e) => route?.requestRow(c, e.currentTarget, gammaLocation, () => true)}
        >
          Choose Gamma fixture
        </button>
      </>
    )
  }
  function Harness() {
    const [value, setValue] = useState(a.id)
    return (
      <ProjectSwitcher
        client={model.session}
        value={value}
        markers={markers}
        choose={(id) => {
          chosen(id)
          setValue(id)
        }}
      >
        <Rows />
      </ProjectSwitcher>
    )
  }
  render(
    <I18nextProvider i18n={createI18n('en')}>
      <Harness />
    </I18nextProvider>,
  )
  return {
    ...model,
    markers,
    chosen,
    reentered,
    gammaProbe,
    user: userEvent.setup(),
    captureGamma() {
      const captured = gammaRequest
      if (!captured) throw Error('Missing real route')
      return captured
    },
    arm(callback: () => void) {
      next = callback
    },
  }
}
test('a row request holds the shared transition before a nested legitimate row host getter', async () => {
  const h = reentrySetup(),
    release = h.markers.hold()
  try {
    h.arm(h.captureGamma())
    await h.user.click(screen.getByRole('button', { name: 'Choose Beta fixture' }))
    expect(h.reentered).toHaveBeenCalledOnce()
    expect(h.gammaProbe).not.toHaveBeenCalled()
    expect(screen.getByRole('alertdialog').textContent).toContain('Beta')
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1)
    expect(h.chosen).not.toHaveBeenCalled()
    await h.user.click(screen.getByRole('button', { name: 'Stay here' }))
    await h.user.click(screen.getByRole('button', { name: 'Choose Gamma fixture' }))
    expect(h.gammaProbe).toHaveBeenCalled()
    expect(screen.getByRole('alertdialog').textContent).toContain('Gamma')
    await h.user.click(screen.getByRole('button', { name: 'Discard and switch' }))
    expect(h.chosen).toHaveBeenCalledExactlyOnceWith(c.id)
    expect(h.dispatch).not.toHaveBeenCalled()
  } finally {
    release()
  }
})
test('discard confirmation cannot start another legitimate row request from an origin getter after consuming its modal', async () => {
  const h = reentrySetup(),
    release = h.markers.hold(),
    gamma = h.captureGamma()
  try {
    await h.user.click(screen.getByRole('button', { name: 'Choose Beta fixture' }))
    expect(screen.getByRole('alertdialog').textContent).toContain('Beta')
    h.arm(gamma)
    await h.user.click(screen.getByRole('button', { name: 'Discard and switch' }))
    expect(h.reentered).toHaveBeenCalledOnce()
    expect(h.gammaProbe).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(h.chosen).toHaveBeenCalledExactlyOnceWith(b.id)
    expect(h.dispatch).not.toHaveBeenCalled()
  } finally {
    release()
  }
})
test('a throwing row host getter retires the attempt and permits a fresh gesture', async () => {
  const h = reentrySetup(),
    release = h.markers.hold()
  try {
    h.arm(() => {
      throw Error('fixture')
    })
    await h.user.click(screen.getByRole('button', { name: 'Choose Beta fixture' }))
    expect(h.reentered).toHaveBeenCalledOnce()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(h.chosen).not.toHaveBeenCalled()
    await h.user.click(screen.getByRole('button', { name: 'Choose Gamma fixture' }))
    expect(screen.getByRole('alertdialog').textContent).toContain('Gamma')
    await h.user.click(screen.getByRole('button', { name: 'Discard and switch' }))
    expect(h.chosen).toHaveBeenCalledExactlyOnceWith(c.id)
    expect(h.dispatch).not.toHaveBeenCalled()
  } finally {
    release()
  }
})
