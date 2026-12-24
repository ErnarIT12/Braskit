import type { ClientSession } from '@braskit/client-core'
import { createI18n } from '@braskit/i18n'
import type { PanelVisibility, PanelWindowLocation } from '@braskit/workbench'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { useMemo, useState } from 'react'
import { flushSync } from 'react-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { AppProviders, WorkbenchProjectContext } from '../../providers.tsx'
import { DraftMarkersContext } from '../../project-switch/context.ts'
import { createDraftMarkers } from '../../project-switch/drafts.ts'
import { ProjectSwitcher } from '../../project-switch/ProjectSwitcher.tsx'
import { createReviewHandoff, projectChoice } from '../../review-handoff/model.ts'
import { ReviewHandoffContext } from '../../review-handoff/scope.ts'
import { fakeProjectsSession, project } from '../projects/fake-session.ts'
import { localFilePanel } from './LocalFilePanel.tsx'
import { LOCAL_FILE_MAX_BYTES } from './read-text.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
const alpha = '00000000-0000-4000-8000-000000000001'
const beta = '00000000-0000-4000-8000-000000000002'
const browse = () => screen.getByLabelText('Browse selected files')
const eager = () => screen.getByLabelText('Choose local text files')
const draft = () => screen.getByRole('textbox', { name: 'Local draft' }) as HTMLTextAreaElement
const close = () => screen.getByRole('button', { name: 'Close catalog' })
const open = (ordinal: number, name: string) =>
  screen.getByRole('button', { name: `Open selected ${ordinal}. ${name}` })
const file = (name: string, text: string) => new File([text], name)
function pick(input: HTMLElement, ...files: File[]) {
  fireEvent.click(input)
  fireEvent.change(input, { target: { files } })
}
function setup(initial: string | null = alpha) {
  const h = fakeProjectsSession([project(alpha, 'Alpha'), project(beta, 'Beta')])
  const call = vi.fn(async () => ({ configured: false }))
  const client = { ...h.session, rpc: { call } } as unknown as ClientSession
  const markers = createDraftMarkers()
  const i18n = createI18n('en')
  let outside = false
  let shown = true
  let visibilityProbe: (() => void) | undefined
  const moves = new Set<(outside: boolean) => void>()
  const visibility = new Set<(visible: boolean) => void>()
  const location: PanelWindowLocation = {
    isPoppedOut: () => outside,
    onChange(callback) {
      moves.add(callback)
      return () => void moves.delete(callback)
    },
  }
  const panelVisibility: PanelVisibility = {
    isVisible: () => {
      visibilityProbe?.()
      return shown
    },
    onChange(callback) {
      visibility.add(callback)
      return () => void visibility.delete(callback)
    },
  }
  const Panel = localFilePanel.component
  let forceSameScopeRender = () => {}
  function Harness() {
    const [, renderAgain] = useState(0)
    forceSameScopeRender = () => renderAgain((value) => value + 1)
    const [id, setId] = useState(initial)
    const broker = useMemo(() => (id ? createReviewHandoff(id, client) : null), [id])
    return (
      <ProjectSwitcher
        client={client}
        value={id ?? ''}
        markers={markers}
        choose={projectChoice(broker, (next) => setId(next || null))}
      >
        <WorkbenchProjectContext value={id}>
          <DraftMarkersContext value={markers}>
            <ReviewHandoffContext value={broker}>
              <Panel
                key={id ?? 'shared'}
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
      </ProjectSwitcher>
    )
  }
  const view = render(
    <AppProviders session={client} i18n={i18n}>
      <Harness />
    </AppProviders>,
  )
  return {
    ...h,
    ...view,
    markers,
    call,
    user: userEvent.setup(),
    forceSameScopeRender: () => forceSameScopeRender(),
    probeVisibility(callback: () => void) {
      visibilityProbe = callback
    },
    move(next: boolean) {
      outside = next
      for (const cb of moves) cb(next)
    },
    show(next: boolean) {
      shown = next
      for (const cb of visibility) cb(next)
    },
  }
}
function pauseReader() {
  const reads: Array<() => void> = []
  vi.spyOn(FileReader.prototype, 'readyState', 'get').mockReturnValue(1)
  const abort = vi.spyOn(FileReader.prototype, 'abort').mockImplementation(() => {})
  vi.spyOn(FileReader.prototype, 'readAsArrayBuffer').mockImplementation(function (
    this: FileReader,
  ) {
    const callback = this.onload
    Object.defineProperty(this, 'result', {
      value: new TextEncoder().encode('late synthetic content').buffer,
    })
    reads.push(() => callback?.call(this, new ProgressEvent('load') as ProgressEvent<FileReader>))
  })
  return { reads, abort }
}

test('ordinary catalog picker reads no bytes; only the chosen duplicate handle opens as a draft', async () => {
  const h = setup()
  await waitFor(() => expect(browse()).toHaveProperty('disabled', false))
  await waitFor(() => expect(h.call).toHaveBeenCalledTimes(1))
  const a = file('same.txt', 'private first fixture')
  const b = file('same.txt', 'second selected fixture')
  const aRead = vi.spyOn(a, 'slice')
  const bRead = vi.spyOn(b, 'slice')
  const reader = vi.spyOn(FileReader.prototype, 'readAsArrayBuffer')
  const rpcCount = h.call.mock.calls.length
  expect(browse()).toHaveProperty('multiple', true)
  expect(browse().hasAttribute('webkitdirectory')).toBe(false)
  pick(browse(), a, b)
  expect(open(1, 'same.txt')).toBeTruthy()
  expect(open(2, 'same.txt')).toBeTruthy()
  expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
  expect(reader).not.toHaveBeenCalled()
  expect(aRead).not.toHaveBeenCalled()
  expect(bRead).not.toHaveBeenCalled()
  await h.user.click(open(2, 'same.txt'))
  await waitFor(() => expect(draft().value).toBe('second selected fixture'))
  expect(reader).toHaveBeenCalledOnce()
  expect(bRead).toHaveBeenCalledOnce()
  expect(aRead).not.toHaveBeenCalled()
  expect(h.container.textContent).not.toContain('private first fixture')
  expect(screen.queryByRole('button', { name: 'Open selected 2. same.txt' })).toBeNull()
  await h.user.click(open(1, 'same.txt'))
  await waitFor(() => expect(draft().value).toBe('private first fixture'))
  expect(aRead).toHaveBeenCalledOnce()
  expect(reader).toHaveBeenCalledTimes(2)
  await h.user.click(close())
  expect(draft().value).toBe('private first fixture')
  expect(h.call).toHaveBeenCalledTimes(rpcCount)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('oversized catalog selection and unavailable file do not read; previously open eager draft survives', async () => {
  const h = setup()
  pick(eager(), file('existing.txt', 'existing draft'))
  await waitFor(() => expect(draft().value).toBe('existing draft'))
  const reader = vi.spyOn(FileReader.prototype, 'readAsArrayBuffer')
  const tooLarge = new File([new Uint8Array(LOCAL_FILE_MAX_BYTES + 1)], 'large.txt')
  pick(browse(), tooLarge, file('small.txt', 'okay'))
  expect(open(1, 'large.txt')).toHaveProperty('disabled', true)
  expect(screen.getByText('Too large for a draft')).toBeTruthy()
  expect(reader).not.toHaveBeenCalled()
  pick(browse(), ...Array.from({ length: 33 }, (_, i) => file(i + '.txt', 'synthetic')))
  expect(screen.getByText('Select at most 32 files. Nothing was added.')).toBeTruthy()
  expect(reader).not.toHaveBeenCalled()
  expect(draft().value).toBe('existing draft')
  await h.user.click(screen.getByRole('button', { name: 'Clear file' }))
  expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
})

test('close catalog cancels only its pending read and keeps existing dirty draft, late reader ignored', async () => {
  const h = setup()
  pick(eager(), file('existing.txt', 'original'))
  await waitFor(() => expect(draft().value).toBe('original'))
  fireEvent.change(draft(), { target: { value: 'dirty draft' } })
  pick(browse(), file('pending.txt', 'not yet read'))
  const pending = pauseReader()
  act(() => open(1, 'pending.txt').click())
  expect(pending.reads).toHaveLength(1)
  act(() => close().click())
  expect(pending.abort).toHaveBeenCalledOnce()
  expect(draft().value).toBe('dirty draft')
  await act(async () => pending.reads[0]?.())
  expect(draft().value).toBe('dirty draft')
  expect(h.container.textContent).not.toContain('late synthetic content')
})

test.each(['new selection', 'registration ABA', 'connection ABA', 'dock ABA', 'hide ABA'] as const)(
  'old catalog row cannot open across %s',
  async (event) => {
    const h = setup()
    const a = file('old.txt', 'old synthetic')
    const reader = vi.spyOn(FileReader.prototype, 'readAsArrayBuffer')
    pick(browse(), a)
    const old = open(1, 'old.txt')
    const link = h.connection.getState()
    act(() => {
      if (event === 'new selection') pick(browse(), file('new.txt', 'new synthetic'))
      else if (event === 'registration ABA') {
        h.confirm({ remove: [alpha] })
        h.confirm({ upsert: [project(alpha, 'Alpha')] })
      } else if (event === 'connection ABA') {
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(link, true)
      } else if (event === 'dock ABA') {
        h.move(true)
        h.move(false)
      } else {
        h.show(false)
        h.show(true)
      }
      old.click()
    })
    expect(reader).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Open selected 1. old.txt' })).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
  },
)

test('project Stay preserves catalog and dirty draft; Discard switches without resurrecting handles', async () => {
  const h = setup()
  pick(browse(), file('one.txt', 'first'), file('two.txt', 'second'))
  await h.user.click(open(1, 'one.txt'))
  await waitFor(() => expect(draft().value).toBe('first'))
  fireEvent.change(draft(), { target: { value: 'dirty first' } })
  const picker = screen.getByRole('combobox', { name: 'Workbench project' })
  await h.user.selectOptions(picker, beta)
  await screen.findByRole('alertdialog')
  await h.user.click(screen.getByRole('button', { name: 'Stay here' }))
  expect(draft().value).toBe('dirty first')
  expect(open(2, 'two.txt')).toBeTruthy()
  await h.user.selectOptions(picker, beta)
  await h.user.click(await screen.findByRole('button', { name: 'Discard and switch' }))
  expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Open selected 2. two.txt' })).toBeNull()
  await h.user.selectOptions(screen.getByRole('combobox', { name: 'Workbench project' }), alpha)
  expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Open selected 2. two.txt' })).toBeNull()
})

test('shared workspace browse works, cancelled picker and clean project switch cannot restore handles', async () => {
  const h = setup(null)
  await waitFor(() => expect(browse()).toHaveProperty('disabled', false))
  const old = browse()
  fireEvent.click(old)
  fireEvent(old, new Event('cancel'))
  fireEvent.change(old, { target: { files: [file('ungranted.txt', 'private fixture')] } })
  expect(screen.queryByRole('button', { name: 'Open selected 1. ungranted.txt' })).toBeNull()
  pick(browse(), file('shared.txt', 'selected shared file'))
  expect(open(1, 'shared.txt')).toBeTruthy()
  await h.user.selectOptions(screen.getByRole('combobox', { name: 'Workbench project' }), alpha)
  expect(screen.queryByRole('button', { name: 'Open selected 1. shared.txt' })).toBeNull()
  expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
})

test('a same-turn draft edit prevents a stale catalog gesture from overwriting the new draft', async () => {
  const h = setup()
  pick(eager(), file('existing.txt', 'original'))
  await waitFor(() => expect(draft().value).toBe('original'))
  pick(browse(), file('new.txt', 'next contents'))
  const old = open(1, 'new.txt')
  const reader = vi.spyOn(FileReader.prototype, 'readAsArrayBuffer')
  act(() => {
    fireEvent.change(draft(), { target: { value: 'edited' } })
    old.click()
  })
  expect(reader).not.toHaveBeenCalled()
  expect(draft().value).toBe('edited')
  expect(old.isConnected).toBe(false)
  expect(open(1, 'new.txt')).not.toBe(old)
  await h.user.click(open(1, 'new.txt'))
  await waitFor(() => expect(draft().value).toBe('next contents'))
  await h.user.selectOptions(screen.getByRole('combobox', { name: 'Open files' }), '0')
  expect(draft().value).toBe('edited')
})

test('reselecting the same display name retires the old row DOM and handle', async () => {
  const h = setup()
  const first = file('same.txt', 'old fixture')
  const second = file('same.txt', 'new fixture')
  const oldRead = vi.spyOn(first, 'slice')
  const newRead = vi.spyOn(second, 'slice')
  pick(browse(), first)
  const old = open(1, 'same.txt')
  pick(browse(), second)
  expect(open(1, 'same.txt')).not.toBe(old)
  expect(old.isConnected).toBe(false)
  old.click()
  expect(oldRead).not.toHaveBeenCalled()
  expect(newRead).not.toHaveBeenCalled()
  await h.user.click(open(1, 'same.txt'))
  await waitFor(() => expect(draft().value).toBe('new fixture'))
  expect(newRead).toHaveBeenCalledOnce()
  expect(oldRead).not.toHaveBeenCalled()
})

test('metadata reentry cannot publish the retired selection over a newer native selection', () => {
  const h = setup()
  const older = file('old.txt', 'older private fixture')
  const newer = file('new.txt', 'newer private fixture')
  const reader = vi.spyOn(FileReader.prototype, 'readAsArrayBuffer')
  const oldInput = browse()
  let reentered = false
  Object.defineProperty(older, 'name', {
    get() {
      if (!reentered) {
        reentered = true
        // Commit the terminal input replacement while the older metadata getter is still active.
        flushSync(() => h.forceSameScopeRender())
        const liveInput = browse()
        expect(liveInput).not.toBe(oldInput)
        pick(liveInput, newer)
      }
      return 'old.txt'
    },
  })
  pick(oldInput, older)
  expect(reentered).toBe(true)
  expect(open(1, 'new.txt')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Open selected 1. old.txt' })).toBeNull()
  expect(reader).not.toHaveBeenCalled()
  expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
})

test('cancelled native input detaches and cannot adopt a late result or cancel a new grant', () => {
  setup()
  const reader = vi.spyOn(FileReader.prototype, 'readAsArrayBuffer')
  const old = browse()
  fireEvent.click(old)
  fireEvent(old, new Event('cancel'))
  expect(old.isConnected).toBe(false)
  const fresh = browse()
  expect(fresh).not.toBe(old)
  fireEvent.click(fresh)
  fireEvent.change(old, { target: { files: [file('stale.txt', 'stale fixture')] } })
  fireEvent(old, new Event('cancel'))
  expect(screen.queryByRole('button', { name: 'Open selected 1. stale.txt' })).toBeNull()
  fireEvent.change(fresh, { target: { files: [file('fresh.txt', 'fresh fixture')] } })
  expect(open(1, 'fresh.txt')).toBeTruthy()
  expect(reader).not.toHaveBeenCalled()
})

test('a delayed eager picker cancellation never releases the catalog native grant', () => {
  setup()
  const old = eager()
  fireEvent.click(old)
  fireEvent(old, new Event('cancel'))
  const fresh = browse()
  fireEvent.click(fresh)
  fireEvent(old, new Event('cancel'))
  fireEvent.change(fresh, { target: { files: [file('catalog.txt', 'private fixture')] } })
  expect(open(1, 'catalog.txt')).toBeTruthy()
  expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
})

test.each([1, 3])(
  'a reentrant host visibility retirement in probe %s cannot authorize a browser read',
  (at) => {
    const h = setup()
    const selected = file('scope.txt', 'private fixture')
    pick(browse(), selected)
    const source = open(1, 'scope.txt')
    const reader = vi.spyOn(FileReader.prototype, 'readAsArrayBuffer')
    let observed = 0
    h.probeVisibility(() => {
      if (++observed === at) {
        h.show(false)
        h.show(true)
      }
    })
    act(() => source.click())
    expect(observed).toBeGreaterThanOrEqual(at)
    expect(reader).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Open selected 1. scope.txt' })).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
  },
)
