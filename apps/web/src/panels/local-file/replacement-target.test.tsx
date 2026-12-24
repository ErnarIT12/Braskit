import type { ClientSession } from '@braskit/client-core'
import { createI18n } from '@braskit/i18n'
import type { PanelWindowLocation } from '@braskit/workbench'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { DraftMarkersContext } from '../../project-switch/context.ts'
import { createDraftMarkers } from '../../project-switch/drafts.ts'
import { AppProviders, WorkbenchProjectContext } from '../../providers.tsx'
import { createReviewHandoff, projectChoice } from '../../review-handoff/model.ts'
import { ReviewHandoffContext } from '../../review-handoff/scope.ts'
import { fakeProjectsSession, project } from '../projects/fake-session.ts'
import { stubDraftUrls } from './download-test-urls.ts'
import { localFilePanel } from './LocalFilePanel.tsx'

const alpha = '00000000-0000-4000-8000-000000000001'
const beta = '00000000-0000-4000-8000-000000000002'
const raw = 'prefix\r\nold 😀\nsuffix\r'
const normalized = 'prefix\nold 😀\nsuffix\n'
const after = 'prefix\r\nnew <b>\nsuffix\r'
const renderedAfter = 'prefix\nnew <b>\nsuffix\n'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const draft = () => screen.getByRole('textbox', { name: 'Local draft' }) as HTMLTextAreaElement
const choose = () => screen.getByLabelText('Choose local text files')
const armButton = () => screen.getByRole('button', { name: 'Choose replacement target' })
const cancelButton = () => screen.queryByRole('button', { name: 'Cancel replacement target' })
const undoButton = () => screen.queryByRole('button', { name: 'Undo proposed replacement' })
const download = () => screen.getByRole('button', { name: 'Download draft copy (.txt)' })
const file = (name: string, text: string) => new File([text], name)

function setup() {
  const fixture = fakeProjectsSession([project(alpha, 'Alpha'), project(beta, 'Beta')])
  const call = vi.fn(async () => ({ configured: false }))
  const client = { ...fixture.session, rpc: { call } } as unknown as ClientSession
  const broker = createReviewHandoff(alpha, client)
  const markers = createDraftMarkers()
  const i18n = createI18n('en')
  const listeners = new Set<(outside: boolean) => void>()
  let outside = false
  const location: PanelWindowLocation = {
    isPoppedOut: () => outside,
    onChange(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
  const panelVisibility = { isVisible: () => true, onChange: () => () => {} }
  function move(next: boolean) {
    outside = next
    for (const listener of listeners) listener(next)
  }
  const Panel = localFilePanel.component
  function tree(id: string | null) {
    return (
      <AppProviders i18n={i18n} session={client}>
        <WorkbenchProjectContext value={id}>
          <DraftMarkersContext value={markers}>
            <ReviewHandoffContext value={broker}>
              <Panel
                params={{}}
                panelId="local-file"
                api={{
                  setTitle() {},
                  close() {},
                  updateParams() {},
                  windowLocation: location,
                  panelVisibility,
                }}
              />
            </ReviewHandoffContext>
          </DraftMarkersContext>
        </WorkbenchProjectContext>
      </AppProviders>
    )
  }
  const view = render(tree(alpha))
  // App routes an accepted ProjectSwitcher choice through this real synchronous
  // retirement boundary, before React commits a different context/layout.
  const chooseProject = projectChoice(broker, (id) => view.rerender(tree(id)))
  const user = userEvent.setup()
  async function open() {
    await user.upload(choose(), [file('same.txt', raw), file('same.txt', 'other old 😀')])
    await screen.findByRole('combobox', { name: 'Open files' })
  }
  async function arm(text = 'old 😀') {
    const element = draft()
    element.focus()
    const start = element.value.indexOf(text)
    element.setSelectionRange(start, start + text.length)
    fireEvent.select(element)
    await user.click(armButton())
    expect(cancelButton()).toBeTruthy()
    return element
  }
  function offer(replacement = 'new <b>') {
    return broker.replacement.offer(alpha, client, replacement, () => true)
  }
  return {
    ...fixture,
    ...view,
    markers,
    user,
    broker,
    call,
    client,
    tree,
    chooseProject,
    open,
    arm,
    offer,
    move,
  }
}

test('a proposed replacement updates only the selected literal draft and its explicit Undo restores raw text', async () => {
  const h = setup()
  const { create } = stubDraftUrls()
  const blobs: Blob[] = []
  create.mockImplementation((blob) => {
    blobs.push(blob as Blob)
    return 'blob:fixture'
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await h.open()
  expect(h.markers.current()).toBeNull()
  await h.arm()
  const offer = h.offer()
  expect(offer?.preview).toEqual({ name: '1. same.txt', oldText: 'old 😀', newText: 'new <b>' })
  expect(draft().value).toBe(normalized)
  act(() => {
    expect(offer?.confirm()).toBe(true)
    // A dirty hold exists even if the workbench switches before the next React commit.
    expect(h.markers.current()).not.toBeNull()
    expect(offer?.confirm()).toBe(false)
  })
  expect(cancelButton()).toBeNull()
  expect(draft().value).toBe(renderedAfter)
  expect(screen.getByText('Proposed replacement applied to the local draft only.')).toBeTruthy()
  expect(undoButton()).toBeTruthy()
  expect(h.container.querySelector('b')).toBeNull()
  await h.user.click(download())
  expect(await blobs[0]!.text()).toBe(after)
  const undo = undoButton()!
  await h.user.click(undo)
  expect(undoButton()).toBeNull()
  expect(draft().value).toBe(normalized)
  expect(h.markers.current()).toBeNull()
  undo.click()
  expect(draft().value).toBe(normalized)
  await h.user.click(download())
  expect(await blobs[1]!.text()).toBe(raw)
  await h.user.selectOptions(screen.getByRole('combobox', { name: 'Open files' }), '1')
  expect(draft().value).toBe('other old 😀')
  expect(h.offer()).toBeNull()
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(h.call).toHaveBeenCalledTimes(1)
})

test.each([
  'selection',
  'edit',
  'switch',
  'close',
  'picker',
  'find',
  'search',
  'cancel',
  'clear',
  'registration',
  'project',
  'reconnect',
  'dock',
] as const)(
  'an armed target and offer retire before a stale %s gesture can apply',
  async (event) => {
    const h = setup()
    await h.open()
    const element = await h.arm()
    const offer = h.offer()
    expect(offer?.permits()).toBe(true)
    const connection = h.connection.getState()
    act(() => {
      if (event === 'selection') {
        element.focus()
        element.setSelectionRange(0, 1)
        fireEvent.select(element)
        // Restore the original offsets in the same turn: the first gesture revoked the lease.
        element.setSelectionRange(7, 13)
        fireEvent.select(element)
      } else if (event === 'edit')
        fireEvent.change(element, { target: { value: 'manually edited' } })
      else if (event === 'switch')
        fireEvent.change(screen.getByRole('combobox', { name: 'Open files' }), {
          target: { value: '1' },
        })
      else if (event === 'close') screen.getByRole('button', { name: 'Close current file' }).click()
      else if (event === 'picker') fireEvent.click(choose())
      else if (event === 'find') screen.getByRole('button', { name: 'Find in draft' }).click()
      else if (event === 'search')
        screen.getByRole('button', { name: 'Search open drafts' }).click()
      else if (event === 'cancel') cancelButton()?.click()
      else if (event === 'clear') screen.getByRole('button', { name: 'Clear all files' }).click()
      else if (event === 'registration') {
        h.confirm({ remove: [alpha] })
        h.confirm({ upsert: [project(alpha, 'Alpha')] })
      } else if (event === 'project') {
        h.chooseProject(beta)
        expect(h.broker.matches(alpha, h.client)).toBe(false)
      } else if (event === 'reconnect') {
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(connection, true)
      } else {
        h.move(true)
        h.move(false)
      }
      expect(offer?.confirm()).toBe(false)
    })
    expect(cancelButton()).toBeNull()
    expect(undoButton()).toBeNull()
    expect(h.offer()).toBeNull()
    if (['clear', 'project', 'reconnect', 'dock'].includes(event))
      expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
    else if (event === 'edit') expect(draft().value).toBe('manually edited')
    else if (event === 'switch' || event === 'close') expect(draft().value).toBe('other old 😀')
    else expect(draft().value).toBe(normalized)
    expect(h.dispatch).not.toHaveBeenCalled()
  },
)

test.each(['edit', 'switch', 'picker', 'clear', 'project', 'dock'] as const)(
  'one-shot Undo is retired by %s and cannot restore a different draft',
  async (event) => {
    const h = setup()
    await h.open()
    await h.arm()
    const offer = h.offer()
    act(() => expect(offer?.confirm()).toBe(true))
    const staleUndo = undoButton()!
    expect(staleUndo).toBeTruthy()
    act(() => {
      if (event === 'edit') fireEvent.change(draft(), { target: { value: 'later draft' } })
      else if (event === 'switch')
        fireEvent.change(screen.getByRole('combobox', { name: 'Open files' }), {
          target: { value: '1' },
        })
      else if (event === 'picker') fireEvent.click(choose())
      else if (event === 'clear') screen.getByRole('button', { name: 'Clear all files' }).click()
      else if (event === 'project') h.chooseProject(beta)
      else {
        h.move(true)
        h.move(false)
      }
      staleUndo.click()
    })
    expect(undoButton()).toBeNull()
    if (event === 'edit') expect(draft().value).toBe('later draft')
    else if (event === 'switch') expect(draft().value).toBe('other old 😀')
    else if (event === 'picker') expect(draft().value).toBe(renderedAfter)
    else expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
    expect(h.dispatch).not.toHaveBeenCalled()
  },
)

test('a missing registration or empty selection cannot create a target, and a new registration requires re-arming', async () => {
  const h = setup()
  await h.open()
  const element = draft()
  element.setSelectionRange(0, 0)
  await h.user.click(armButton())
  expect(cancelButton()).toBeNull()
  expect(h.offer()).toBeNull()
  act(() => h.confirm({ remove: [alpha] }))
  element.focus()
  element.setSelectionRange(7, 13)
  fireEvent.select(element)
  await h.user.click(armButton())
  expect(cancelButton()).toBeNull()
  expect(h.offer()).toBeNull()
  act(() => h.confirm({ upsert: [project(alpha, 'Alpha')] }))
  expect(h.offer()).toBeNull()
  await h.arm()
  expect(h.offer('old 😀')).toBeNull()
  expect(h.offer('new <b>')?.permits()).toBe(true)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('binding listeners observe the synchronous dirty commit before they can revoke source authority', async () => {
  const h = setup()
  await h.open()
  await h.arm()
  let sourceLive = true
  const offer = h.broker.replacement.offer(alpha, h.client, 'new <b>', () => sourceLive)
  expect(offer?.permits()).toBe(true)
  const observations: boolean[] = []
  const observe = () => {
    observations.push(h.markers.current() !== null)
    sourceLive = false
  }
  const offReplacement = h.broker.replacement.subscribe(observe)
  const offForward = h.broker.subscribe(observe)
  try {
    act(() => expect(offer?.confirm()).toBe(true))
    expect(observations).toEqual([true, true])
    expect(sourceLive).toBe(false)
    expect(draft().value).toBe(renderedAfter)
    expect(undoButton()).toBeTruthy()
  } finally {
    offReplacement()
    offForward()
  }
})

test('a hidden destination is not eligible even if its selection and file still match', async () => {
  const h = setup()
  await h.open()
  await h.arm()
  const offer = h.offer()
  expect(offer?.permits()).toBe(true)
  const local = screen.getByTestId('panel-local-file')
  local.hidden = true
  act(() => expect(offer?.confirm()).toBe(false))
  local.hidden = false
  expect(draft().value).toBe(normalized)
  expect(undoButton()).toBeNull()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('the armed display name carries the actual numbered draft even when filenames coincide', async () => {
  const h = setup()
  await h.open()
  await h.user.selectOptions(screen.getByRole('combobox', { name: 'Open files' }), '1')
  await h.arm()
  expect(h.offer()?.preview).toEqual({
    name: '2. same.txt',
    oldText: 'old 😀',
    newText: 'new <b>',
  })
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('a committed context change without the switch helper still retires the old destination', async () => {
  const h = setup()
  await h.open()
  await h.arm()
  const offer = h.offer()
  expect(offer?.permits()).toBe(true)
  // Unlike an accepted App switch, a bare context test only promises post-commit cleanup.
  h.rerender(h.tree(beta))
  expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
  expect(cancelButton()).toBeNull()
  expect(undoButton()).toBeNull()
  act(() => expect(offer?.confirm()).toBe(false))
  expect(h.offer()).toBeNull()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('opening/cancelling Go preserves an armed proposal but an actual jump retires it', async () => {
  const h = setup()
  await h.open()
  const element = await h.arm()
  const offer = h.offer()
  expect(offer?.permits()).toBe(true)
  await h.user.click(screen.getByRole('button', { name: 'Go to position' }))
  await h.user.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(offer?.permits()).toBe(true)
  expect([element.selectionStart, element.selectionEnd]).toEqual([7, 13])
  await h.user.click(screen.getByRole('button', { name: 'Go to position' }))
  const line = screen.getByRole('textbox', { name: 'Line' })
  const column = screen.getByRole('textbox', { name: 'Column (UTF-16)' })
  await h.user.clear(line)
  await h.user.type(line, '1')
  await h.user.clear(column)
  await h.user.type(column, '1')
  await h.user.click(screen.getByRole('button', { name: 'Go' }))
  expect([element.selectionStart, element.selectionEnd]).toEqual([0, 0])
  expect(cancelButton()).toBeNull()
  expect(offer?.confirm()).toBe(false)
  expect(element.value).toBe(normalized)
  expect(h.markers.current()).toBeNull()
  expect(h.call).toHaveBeenCalledTimes(1)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('no-op outdent preserves the exact offer and actual indent retires it', async () => {
  const h = setup()
  await h.open()
  const element = await h.arm()
  const offer = h.offer()
  expect(offer?.permits()).toBe(true)
  await h.user.click(screen.getByRole('button', { name: 'Outdent lines' }))
  expect(screen.getByText('No indentation changed.')).toBeTruthy()
  expect(offer?.permits()).toBe(true)
  await h.user.click(screen.getByRole('button', { name: 'Indent lines' }))
  expect(element.value).toBe('prefix\n  old 😀\nsuffix\n')
  expect([element.selectionStart, element.selectionEnd]).toEqual([9, 15])
  expect(cancelButton()).toBeNull()
  expect(offer?.confirm()).toBe(false)
  expect(h.markers.current()).not.toBeNull()
  expect(h.call).toHaveBeenCalledTimes(1)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test.each(['find', 'search'] as const)(
  'open %s focuses its input after retiring an armed replacement in the parent',
  async (mode) => {
    const h = setup()
    await h.open()
    await h.arm()
    const old = h.offer()
    expect(old).not.toBeNull()
    await h.user.click(
      screen.getByRole('button', {
        name: mode === 'find' ? 'Find in draft' : 'Search open drafts',
      }),
    )
    expect(document.activeElement).toBe(
      screen.getByRole('textbox', {
        name: mode === 'find' ? 'Find literal text' : 'Search literal text in open drafts',
      }),
    )
    expect(cancelButton()).toBeNull()
    expect(old?.confirm()).toBe(false)
    expect(draft().value).toBe(normalized)
    expect(h.markers.current()).toBeNull()
    expect(h.dispatch).not.toHaveBeenCalled()
  },
)

test('duplicating selected logical lines retires the old replacement offer before editing', async () => {
  const h = setup()
  await h.open()
  const element = await h.arm()
  const offer = h.offer()
  expect(offer?.permits()).toBe(true)
  await h.user.click(screen.getByRole('button', { name: 'Duplicate lines' }))
  expect(element.value).toBe('prefix\nold 😀\nold 😀\nsuffix\n')
  expect([element.selectionStart, element.selectionEnd]).toEqual([14, 20])
  expect(cancelButton()).toBeNull()
  expect(offer?.confirm()).toBe(false)
  expect(h.markers.current()).not.toBeNull()
  expect(h.call).toHaveBeenCalledTimes(1)
  expect(h.dispatch).not.toHaveBeenCalled()
})
