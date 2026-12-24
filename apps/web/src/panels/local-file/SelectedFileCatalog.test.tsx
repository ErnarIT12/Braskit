import type { ClientSession } from '@braskit/client-core'
import { createI18n, resources } from '@braskit/i18n'
import type { PanelVisibility, PanelWindowLocation } from '@braskit/workbench'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
import { stubDraftUrls } from './download-test-urls.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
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
function setup(initial: string | null = alpha, language: 'en' | 'ru' = 'en') {
  const h = fakeProjectsSession([project(alpha, 'Alpha'), project(beta, 'Beta')])
  const call = vi.fn(async () => ({ configured: false }))
  const client = { ...h.session, rpc: { call } } as unknown as ClientSession
  const markers = createDraftMarkers()
  const i18n = createI18n(language)
  let outside = false
  let shown = true
  let visibilityProbe: (() => void) | undefined
  let locationProbe: (() => void) | undefined
  const moves = new Set<(outside: boolean) => void>()
  const visibility = new Set<(visible: boolean) => void>()
  const location: PanelWindowLocation = {
    isPoppedOut: () => {
      locationProbe?.()
      return outside
    },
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
    probeLocation(callback: () => void) {
      locationProbe = callback
    },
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

const createDraft = () => screen.getByRole('button', { name: 'New text draft' })
const name = () => screen.getByTestId('local-file-name')

test('new blank text draft has truthful empty baseline, dirty edits, and fixed copy download without source reads', async () => {
  const h = setup()
  const reader = vi.spyOn(FileReader.prototype, 'readAsArrayBuffer')
  const blobs: Blob[] = []
  const { create } = stubDraftUrls()
  create.mockImplementation((blob) => {
    blobs.push(blob as Blob)
    return 'blob:untitled'
  })
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await waitFor(() => expect(createDraft()).toHaveProperty('disabled', false))
  await waitFor(() => expect(h.call).toHaveBeenCalledTimes(1))
  await h.user.click(createDraft())
  expect(name().textContent).toBe('untitled-1.txt')
  expect(screen.getByText('New text draft · not a file on disk')).toBeTruthy()
  expect(draft().value).toBe('')
  expect(h.markers.current()).toBeNull()
  await h.user.click(screen.getByRole('button', { name: 'Compare with empty draft' }))
  expect(screen.getByText('The new draft is empty.')).toBeTruthy()
  expect(screen.queryByText('No line changes. The original file was not changed.')).toBeNull()
  fireEvent.change(draft(), { target: { value: 'temporary\n😀' } })
  expect(h.markers.current()).not.toBeNull()
  await h.user.click(screen.getByRole('button', { name: 'Compare with empty draft' }))
  expect(screen.getByTestId('local-file-diff').textContent).toContain('+ temporary')
  await h.user.click(screen.getByRole('button', { name: 'Download draft copy (.txt)' }))
  expect(await blobs[0]!.text()).toBe('temporary\n😀')
  expect(download).toHaveBeenCalledOnce()
  expect((download.mock.contexts[0] as HTMLAnchorElement).download).toBe('braskit-draft.txt')
  await h.user.click(screen.getByRole('button', { name: 'Clear draft text' }))
  expect(draft().value).toBe('')
  expect(h.markers.current()).toBeNull()
  await h.user.click(screen.getByRole('button', { name: 'Close draft' }))
  expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
  expect(reader).not.toHaveBeenCalled()
  expect(h.call).toHaveBeenCalledTimes(1)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('an untitled draft observes the actual workbench dirty guard and cannot survive discard/switch', async () => {
  const h = setup()
  await h.user.click(createDraft())
  const first = draft()
  first.focus()
  fireEvent.change(first, { target: { value: 'only Alpha' } })
  const picker = screen.getByRole('combobox', { name: 'Workbench project' })
  await h.user.selectOptions(picker, beta)
  await screen.findByRole('alertdialog')
  await h.user.click(screen.getByRole('button', { name: 'Stay here' }))
  expect(draft().value).toBe('only Alpha')
  await h.user.selectOptions(picker, beta)
  await h.user.click(await screen.findByRole('button', { name: 'Discard and switch' }))
  expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
  await h.user.selectOptions(screen.getByRole('combobox', { name: 'Workbench project' }), alpha)
  expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('New is absent in Shared and localized in a real registered project', async () => {
  const shared = setup(null)
  expect(screen.queryByRole('button', { name: 'New text draft' })).toBeNull()
  shared.unmount()
  const ru = setup(alpha, 'ru')
  const strings = resources.ru.translation.panel.localFile.untitled
  await ru.user.click(screen.getByRole('button', { name: strings.create }))
  expect(screen.getByText(strings.badge)).toBeTruthy()
  await ru.user.click(screen.getByRole('button', { name: strings.compare }))
  expect(screen.getByText(strings.empty)).toBeTruthy()
})

test('simultaneous clicks and a reentrant host callback can publish only one exact new draft', async () => {
  const h = setup()
  const old = createDraft()
  let probed = false
  h.probeVisibility(() => {
    if (!probed) {
      probed = true
      old.click()
    }
  })
  act(() => {
    old.click()
    old.click()
  })
  expect(probed).toBe(true)
  expect(name().textContent).toBe('untitled-1.txt')
  expect(screen.queryByRole('combobox', { name: 'Open drafts' })).toBeNull()
  expect(old.isConnected).toBe(false)
  await h.user.click(createDraft())
  expect(name().textContent).toBe('untitled-2.txt')
  expect(
    screen.getByRole('combobox', { name: 'Open drafts' }).querySelectorAll('option'),
  ).toHaveLength(2)
})

test('a retired pending publication rolls back before releasing the shared reservation; fresh creation is possible', async () => {
  const h = setup()
  const old = createDraft()
  act(() => {
    old.click()
    h.show(false)
    h.show(true)
    old.click()
  })
  expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
  expect(old.isConnected).toBe(false)
  await h.user.click(createDraft())
  expect(draft().value).toBe('')
  expect(screen.queryByRole('combobox', { name: 'Open drafts' })).toBeNull()
  expect(h.markers.current()).toBeNull()
})

test.each(['visibility', 'registration', 'connection', 'route'] as const)(
  'an old New gesture cannot cross same-turn %s retirement',
  async (event) => {
    const h = setup()
    const old = createDraft()
    act(() => {
      if (event === 'visibility') {
        h.show(false)
        h.show(true)
      } else if (event === 'registration') {
        h.confirm({ remove: [alpha] })
        h.confirm({ upsert: [project(alpha, 'Alpha')] })
      } else if (event === 'connection') {
        const link = h.connection.getState()
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(link, true)
      } else
        fireEvent.change(screen.getByRole('combobox', { name: 'Workbench project' }), {
          target: { value: beta },
        })
      old.click()
    })
    expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
    expect(old.isConnected).toBe(false)
    await h.user.click(createDraft())
    expect(draft().value).toBe('')
    expect(h.dispatch).not.toHaveBeenCalled()
  },
)

test('a native host visibility accessor cannot authorize stale New and a pending new draft cannot steal a different focus', async () => {
  const h = setup()
  const old = createDraft()
  let read = false
  h.probeVisibility(() => {
    if (!read) {
      read = true
      h.show(false)
      h.show(true)
    }
  })
  act(() => old.click())
  expect(read).toBe(true)
  expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
  const next = createDraft(),
    other = eager()
  next.focus()
  act(() => {
    next.click()
    other.focus()
  })
  expect(draft().value).toBe('')
  expect(document.activeElement).toBe(other)
})

test('native picker reservations fence New in empty state and stale cancellation cannot release a new draft publication', async () => {
  setup()
  const reader = vi.spyOn(FileReader.prototype, 'readAsArrayBuffer')
  fireEvent.click(eager())
  fireEvent.click(createDraft())
  expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
  fireEvent(eager(), new Event('cancel'))
  const input = browse()
  fireEvent.click(input)
  fireEvent.click(createDraft())
  expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
  fireEvent(input, new Event('cancel'))
  const fresh = createDraft()
  act(() => {
    fresh.click()
    fireEvent(eager(), new Event('cancel'))
    fresh.click()
  })
  expect(draft().value).toBe('')
  expect(screen.queryByRole('combobox', { name: 'Open drafts' })).toBeNull()
  expect(reader).not.toHaveBeenCalled()
})

test('mix empty new drafts with a selected file, avoid name collisions and enforce six entries', async () => {
  const h = setup()
  const reader = vi.spyOn(FileReader.prototype, 'readAsArrayBuffer')
  const source = file('untitled-2.txt', 'original\r\ntext')
  pick(eager(), source)
  await waitFor(() => expect(draft().value).toBe('original\ntext'))
  await h.user.click(createDraft())
  expect(name().textContent).toBe('untitled-3.txt')
  expect(reader).toHaveBeenCalledOnce()
  const switcher = () => screen.getByRole('combobox', { name: 'Open drafts' })
  await h.user.selectOptions(switcher(), '0')
  expect(draft().value).toBe('original\ntext')
  expect(screen.getByRole('button', { name: 'Reset draft' })).toBeTruthy()
  await h.user.selectOptions(switcher(), '2')
  for (let i = 0; i < 4; i++) await h.user.click(createDraft())
  expect(switcher().querySelectorAll('option')).toHaveLength(6)
  expect(createDraft()).toHaveProperty('disabled', true)
  await h.user.click(screen.getByRole('button', { name: 'Close draft' }))
  expect(switcher().querySelectorAll('option')).toHaveLength(5)
  expect(createDraft()).toHaveProperty('disabled', false)
  expect(reader).toHaveBeenCalledOnce()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('closing the only new draft leaves selected catalog handles unmodified and a pending reader blocks creation', async () => {
  const h = setup()
  pick(browse(), file('later.txt', 'selected not read'))
  await h.user.click(createDraft())
  await h.user.click(screen.getByRole('button', { name: 'Close draft' }))
  expect(open(1, 'later.txt')).toBeTruthy()
  expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
  const pending = pauseReader()
  await h.user.click(open(1, 'later.txt'))
  expect(createDraft()).toHaveProperty('disabled', true)
  fireEvent.click(createDraft())
  expect(pending.reads).toHaveLength(1)
  await h.user.click(screen.getByRole('button', { name: 'Clear all files' }))
  expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
  await h.user.click(createDraft())
  expect(draft().value).toBe('')
  act(() => pending.reads[0]?.())
  expect(draft().value).toBe('')
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('a final registration probe that commits a different real route retires the old New gesture', async () => {
  const h = setup()
  const old = createDraft()
  const selector = screen.getByRole('combobox', { name: 'Workbench project' })
  const getRows = h.store.getState
  let visibilityChecked = false,
    reads = 0,
    switched = false
  h.probeVisibility(() => {
    visibilityChecked = true
  })
  const probe = vi.spyOn(h.store, 'getState').mockImplementation(() => {
    const rows = getRows()
    if (visibilityChecked && !switched && ++reads === 3) {
      switched = true
      fireEvent.change(selector, { target: { value: beta } })
    }
    return rows
  })
  try {
    act(() => old.click())
    expect(switched).toBe(true)
    expect(selector).toHaveProperty('value', beta)
    expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
  } finally {
    probe.mockRestore()
  }
  expect(old.isConnected).toBe(false)
  await h.user.click(createDraft())
  expect(draft().value).toBe('')
  expect(h.dispatch).not.toHaveBeenCalled()
})

test.each(['eager', 'catalog'] as const)(
  '%s read preflight blocks a reentrant New between preparation and reservation, without consuming its ID',
  async (kind) => {
    const h = setup()
    const oldNew = createDraft()
    const input = eager()
    const selected = file('selected.txt', 'source')
    let probed = 0,
      attempted = false
    const attempt = () => {
      if (++probed === (kind === 'eager' ? 4 : 6)) {
        attempted = true
        oldNew.click()
      }
    }
    const pending = pauseReader()
    if (kind === 'eager') {
      fireEvent.click(input)
      h.probeLocation(attempt)
      act(() => fireEvent.change(input, { target: { files: [selected] } }))
    } else {
      pick(browse(), selected)
      h.probeVisibility(attempt)
      act(() => open(1, 'selected.txt').click())
    }
    expect(attempted).toBe(true)
    expect(pending.reads).toHaveLength(1)
    expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
    await act(async () => pending.reads[0]?.())
    expect(name().textContent).toBe('selected.txt')
    // One imported ID, no duplicate or phantom untitled publication.
    await h.user.click(createDraft())
    expect(name().textContent).toBe('untitled-2.txt')
    expect(
      screen.getByRole('combobox', { name: 'Open drafts' }).querySelectorAll('option'),
    ).toHaveLength(2)
    expect(h.dispatch).not.toHaveBeenCalled()
  },
)

test.each(['eager', 'catalog'] as const)(
  'an accepted New reservation excludes a stale %s native action before commit',
  (kind) => {
    setup()
    const reader = vi.spyOn(FileReader.prototype, 'readAsArrayBuffer')
    const selected = file('selected.txt', 'must not be read')
    if (kind === 'catalog') pick(browse(), selected)
    const oldNew = createDraft(),
      oldEager = eager()
    const oldRow = kind === 'catalog' ? open(1, 'selected.txt') : null
    act(() => {
      oldNew.click()
      if (oldRow) oldRow.click()
      else {
        fireEvent.click(oldEager)
        fireEvent.change(oldEager, { target: { files: [selected] } })
      }
    })
    expect(name().textContent).toBe('untitled-1.txt')
    expect(draft().value).toBe('')
    expect(reader).not.toHaveBeenCalled()
  },
)

test('catalog picker host probe that already grants New cannot overwrite its token with a stale chooser', () => {
  const h = setup()
  const oldNew = createDraft(),
    input = browse()
  let attempted = false
  h.probeLocation(() => {
    if (!attempted) {
      attempted = true
      oldNew.click()
    }
  })
  act(() => {
    fireEvent.click(input)
    fireEvent.change(input, { target: { files: [file('ignored.txt', 'not granted')] } })
  })
  expect(attempted).toBe(true)
  expect(name().textContent).toBe('untitled-1.txt')
  expect(screen.queryByRole('button', { name: 'Open selected 1. ignored.txt' })).toBeNull()
})

test.each(['disabled', 'hidden'] as const)(
  'the final route probe that makes the old New button %s cannot publish a draft',
  async (kind) => {
    const h = setup()
    const source = createDraft() as HTMLButtonElement
    const getRows = h.store.getState
    let visibilityChecked = false,
      reads = 0,
      changed = false
    h.probeVisibility(() => {
      visibilityChecked = true
    })
    const probe = vi.spyOn(h.store, 'getState').mockImplementation(() => {
      const rows = getRows()
      if (visibilityChecked && !changed && ++reads === 4) {
        changed = true
        if (kind === 'disabled') source.disabled = true
        else source.hidden = true
      }
      return rows
    })
    try {
      act(() => source.click())
      expect(changed).toBe(true)
      expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
    } finally {
      probe.mockRestore()
      source.disabled = false
      source.hidden = false
    }
    await h.user.click(createDraft())
    expect(name().textContent).toBe('untitled-1.txt')
  },
)

const namedCopy = () =>
  screen.getByRole('button', { name: resources.en.translation.panel.localFile.namedCopy.open })
const namedRegion = () =>
  screen.getByRole('region', { name: resources.en.translation.panel.localFile.namedCopy.title })
const namedInput = () =>
  within(namedRegion()).getByRole('textbox', {
    name: resources.en.translation.panel.localFile.namedCopy.filename,
  }) as HTMLInputElement
const namedConfirm = () =>
  within(namedRegion()).getByRole('button', {
    name: resources.en.translation.panel.localFile.namedCopy.confirm,
  })
const namedCancel = () =>
  within(namedRegion()).getByRole('button', {
    name: resources.en.translation.panel.localFile.namedCopy.cancel,
  })
async function openNamed(h: ReturnType<typeof setup>) {
  await h.user.click(namedCopy())
  expect(namedRegion()).toBeTruthy()
}
test('named copy is available only on the registered main workbench; preview, invalid names and cancel allocate nothing', async () => {
  const shared = setup(null)
  pick(eager(), file('shared.ts', 'text'))
  await waitFor(() => expect(draft().value).toBe('text'))
  expect(screen.getByRole('button', { name: 'Download draft copy (.txt)' })).toBeTruthy()
  expect(
    screen.queryByRole('button', { name: resources.en.translation.panel.localFile.namedCopy.open }),
  ).toBeNull()
  shared.unmount()
  const h = setup()
  const { create } = stubDraftUrls()
  pick(eager(), file('example.ts', 'original'), file('example.copy.ts', 'other source'))
  await waitFor(() => expect(draft().value).toBe('original'))
  await openNamed(h)
  expect(namedInput()).toHaveProperty('value', 'braskit-draft-copy.ts')
  expect(create).not.toHaveBeenCalled()
  for (const value of ['../bad.ts', 'CON.ts', 'example.ts', 'EXAMPLE.COPY.TS', 'bad.exe']) {
    fireEvent.change(namedInput(), { target: { value } })
    expect(namedConfirm()).toHaveProperty('disabled', true)
    fireEvent.click(namedConfirm())
  }
  expect(create).not.toHaveBeenCalled()
  await h.user.click(namedCancel())
  expect(
    screen.queryByRole('region', {
      name: resources.en.translation.panel.localFile.namedCopy.title,
    }),
  ).toBeNull()
  expect(create).not.toHaveBeenCalled()
})
test('confirmed named copy exports literal raw draft bytes with a suggested code extension, no edit or provider request', async () => {
  const h = setup(),
    blobs: Blob[] = []
  const { create } = stubDraftUrls()
  create.mockImplementation((blob) => {
    blobs.push(blob as Blob)
    return 'blob:named-draft'
  })
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  pick(eager(), file('example.ts', 'old\r\nlast'))
  await waitFor(() => expect(draft().value).toBe('old\nlast'))
  await waitFor(() => expect(h.call).toHaveBeenCalledTimes(1))
  fireEvent.change(draft(), { target: { value: 'updated\nlast' } })
  const dirty = h.markers.current()
  await openNamed(h)
  expect(namedInput()).toHaveProperty('value', 'example.copy.ts')
  expect(create).not.toHaveBeenCalled()
  fireEvent.change(namedInput(), { target: { value: 'my.copy.ts' } })
  await h.user.click(namedConfirm())
  expect(click).toHaveBeenCalledOnce()
  expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe('my.copy.ts')
  expect(await blobs[0]!.text()).toBe('updated\r\nlast')
  expect(draft().value).toBe('updated\nlast')
  expect(h.markers.current()).toBe(dirty)
  expect(h.call).toHaveBeenCalledTimes(1)
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(
    screen.getByText(resources.en.translation.panel.localFile.namedCopy.requested),
  ).toBeTruthy()
})
test('a new untitled draft may use its own internal suggested name and cancel without creating a file', async () => {
  const h = setup(),
    { create } = stubDraftUrls()
  await h.user.click(createDraft())
  await openNamed(h)
  expect(namedInput().value).toBe(name().textContent)
  await h.user.click(namedCancel())
  expect(create).not.toHaveBeenCalled()
  expect(h.markers.current()).toBeNull()
})
test.each([
  'edit',
  'replacement file',
  'visibility',
  'registration',
  'connection',
  'route',
] as const)('an old named confirmation cannot cross same-turn %s retirement', async (event) => {
  const h = setup(),
    { create } = stubDraftUrls()
  pick(eager(), file('first.ts', 'first'), file('second.ts', 'second'))
  await waitFor(() => expect(draft().value).toBe('first'))
  await openNamed(h)
  const old = namedConfirm()
  act(() => {
    if (event === 'edit') fireEvent.change(draft(), { target: { value: 'changed' } })
    else if (event === 'replacement file')
      fireEvent.change(screen.getByRole('combobox', { name: 'Open files' }), {
        target: { value: '1' },
      })
    else if (event === 'visibility') {
      h.show(false)
      h.show(true)
    } else if (event === 'registration') {
      h.confirm({ remove: [alpha] })
      h.confirm({ upsert: [project(alpha, 'Alpha')] })
    } else if (event === 'connection') {
      const link = h.connection.getState()
      h.connection.setState({ status: 'connecting', attempt: 1 }, true)
      h.connection.setState(link, true)
    } else
      fireEvent.change(screen.getByRole('combobox', { name: 'Workbench project' }), {
        target: { value: beta },
      })
    old.click()
  })
  expect(create).not.toHaveBeenCalled()
})
test('named URL host callback can neither reenter confirmation or fixed copy nor publish after visibility retirement', async () => {
  const h = setup(),
    { create, revoke } = stubDraftUrls()
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  pick(eager(), file('example.ts', 'original'))
  await waitFor(() => expect(draft().value).toBe('original'))
  await openNamed(h)
  const first = namedConfirm()
  const fixed = screen.getByRole('button', { name: 'Download draft copy (.txt)' })
  create.mockImplementationOnce(() => {
    fireEvent.click(first)
    fixed.click()
    h.show(false)
    h.show(true)
    fireEvent.click(fixed)
    return 'blob:retired-named'
  })
  act(() => first.click())
  expect(create).toHaveBeenCalledOnce()
  expect(click).not.toHaveBeenCalled()
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:retired-named')
  await openNamed(h)
  const second = namedConfirm()
  create.mockImplementationOnce(() => {
    fireEvent.click(second)
    fixed.click()
    return 'blob:accepted-named'
  })
  await h.user.click(second)
  expect(create).toHaveBeenCalledTimes(2)
  expect(click).toHaveBeenCalledOnce()
})
test('native filename change in a URL callback cannot authorize a different live name', async () => {
  const h = setup(),
    { create, revoke } = stubDraftUrls()
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  pick(eager(), file('example.ts', 'original'))
  await waitFor(() => expect(draft().value).toBe('original'))
  await openNamed(h)
  const input = namedInput(),
    setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  create.mockImplementationOnce(() => {
    Reflect.apply(setter, input, ['different.ts'])
    return 'blob:changed-name'
  })
  await h.user.click(namedConfirm())
  expect(create).toHaveBeenCalledOnce()
  expect(click).not.toHaveBeenCalled()
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:changed-name')
})

test('changing the suggested filename retires an old confirmation and the current valid name works', async () => {
  const h = setup(),
    { create } = stubDraftUrls()
  create.mockReturnValue('blob:named-change')
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  pick(eager(), file('example.ts', 'original'))
  await waitFor(() => expect(draft().value).toBe('original'))
  await openNamed(h)
  const old = namedConfirm()
  act(() => {
    fireEvent.change(namedInput(), { target: { value: 'next.copy.ts' } })
    old.click()
  })
  expect(create).not.toHaveBeenCalled()
  await h.user.click(namedConfirm())
  expect(create).toHaveBeenCalledOnce()
  expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe('next.copy.ts')
})

test('Russian named copy labels do not change the literal spelling', async () => {
  const h = setup(alpha, 'ru'),
    { create } = stubDraftUrls()
  const labels = resources.ru.translation.panel.localFile.namedCopy
  const input = screen.getByLabelText(resources.ru.translation.panel.localFile.choose)
  pick(input, file('example.ts', 'original'))
  await waitFor(() => expect(screen.getByTestId('local-file-name').textContent).toBe('example.ts'))
  await h.user.click(screen.getByRole('button', { name: labels.open }))
  const region = screen.getByRole('region', { name: labels.title })
  expect(within(region).getByRole('textbox', { name: labels.filename })).toHaveProperty(
    'value',
    'example.copy.ts',
  )
  await h.user.click(within(region).getByRole('button', { name: labels.cancel }))
  expect(create).not.toHaveBeenCalled()
})

test('fixed copy cannot acquire a second physical lease after same-turn visibility retirement', async () => {
  const h = setup(),
    { create, revoke } = stubDraftUrls()
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  pick(eager(), file('example.ts', 'original'))
  await waitFor(() => expect(draft().value).toBe('original'))
  const fixed = screen.getByRole('button', { name: 'Download draft copy (.txt)' })
  create.mockImplementationOnce(() => {
    h.show(false)
    h.show(true)
    fireEvent.click(fixed)
    return 'blob:retired-fixed'
  })
  act(() => fixed.click())
  expect(create).toHaveBeenCalledOnce()
  expect(click).not.toHaveBeenCalled()
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:retired-fixed')
  create.mockReturnValueOnce('blob:fresh-fixed')
  await h.user.click(screen.getByRole('button', { name: 'Download draft copy (.txt)' }))
  expect(create).toHaveBeenCalledTimes(2)
  expect(click).toHaveBeenCalledOnce()
})
