import { createI18n, resources } from '@braskit/i18n'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { useState } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeProjectsSession, project } from '../panels/projects/fake-session.ts'
import { createDraftMarkers } from './drafts.ts'
import { ProjectSwitcher } from './ProjectSwitcher.tsx'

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
