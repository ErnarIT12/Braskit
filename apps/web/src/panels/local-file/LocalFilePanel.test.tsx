import type { ClientSession } from '@braskit/client-core'
import { createI18n, resources } from '@braskit/i18n'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { AppProviders, WorkbenchProjectContext } from '../../providers.tsx'
import { DraftMarkersContext } from '../../project-switch/context.ts'
import { createDraftMarkers } from '../../project-switch/drafts.ts'
import { fakeProjectsSession } from '../projects/fake-session.ts'
import { stubDraftUrls } from './download-test-urls.ts'
import { localFilePanel } from './LocalFilePanel.tsx'

const alpha = '00000000-0000-4000-8000-000000000001'
const beta = '00000000-0000-4000-8000-000000000002'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function setup(language: 'en' | 'ru' = 'en') {
  const markers = createDraftMarkers()
  const fixture = fakeProjectsSession([])
  const call = vi.fn(async () => ({ configured: false }))
  const session = { ...fixture.session, rpc: { call } } as unknown as ClientSession
  const i18n = createI18n(language)
  const Panel = localFilePanel.component
  const listeners = new Set<(outside: boolean) => void>()
  let poppedOut = false
  const windowLocation = {
    isPoppedOut: () => poppedOut,
    onChange(listener: (outside: boolean) => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
  function move(outside: boolean) {
    poppedOut = outside
    for (const listener of listeners) listener(outside)
  }
  const project = (id: string) => (
    <AppProviders i18n={i18n} session={session}>
      <WorkbenchProjectContext value={id}>
        <DraftMarkersContext value={markers}>
          <Panel
            params={{}}
            panelId="local-file"
            api={{ setTitle() {}, close() {}, updateParams() {}, windowLocation }}
          />
        </DraftMarkersContext>
      </WorkbenchProjectContext>
    </AppProviders>
  )
  const view = render(project(alpha))
  return { ...fixture, markers, call, project, move, listeners, ...view }
}

const choose = () => screen.getByLabelText('Choose local text files')
const draft = () => screen.getByRole('textbox', { name: 'Local draft' }) as HTMLTextAreaElement
const clear = () => screen.getByRole('button', { name: /^Clear (file|all files)$/ })
function pick(...files: File[]) {
  fireEvent.click(choose())
  fireEvent.change(choose(), { target: { files } })
}
const file = (name: string, text: string) => new File([text], name)

function pauseReader() {
  const reads: Array<() => void> = []
  vi.spyOn(FileReader.prototype, 'readyState', 'get').mockReturnValue(1)
  const abort = vi.spyOn(FileReader.prototype, 'abort').mockImplementation(() => {})
  vi.spyOn(FileReader.prototype, 'readAsArrayBuffer').mockImplementation(function (
    this: FileReader,
  ) {
    const callback = this.onload
    const result = new TextEncoder().encode('late private fixture').buffer
    Object.defineProperty(this, 'result', { value: result })
    reads.push(() => callback?.call(this, new ProgressEvent('load') as ProgressEvent<FileReader>))
  })
  return { reads, abort }
}

test('opens, edits, compares and clears a File without new RPCs', async () => {
  const h = setup()
  await waitFor(() => expect(h.call).toHaveBeenCalledTimes(1))
  const user = userEvent.setup()
  await user.upload(choose(), file('local source.ts', '<b>literal fixture</b>'))
  expect((await screen.findByTestId('local-file-name')).textContent).toBe('local source.ts')
  expect(draft().value).toBe('<b>literal fixture</b>')
  expect(h.container.querySelector('b')).toBeNull()
  fireEvent.change(draft(), { target: { value: 'new text' } })
  expect(screen.queryByTestId('local-file-diff')).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Compare draft' }))
  const comparison = screen.getByTestId('local-file-diff').textContent
  expect(comparison).toContain('− <b>literal fixture</b>')
  expect(comparison).toContain('+ new text')
  expect(h.container.querySelector('b')).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Reset draft' }))
  expect(draft().value).toBe('<b>literal fixture</b>')
  expect(screen.queryByTestId('local-file-diff')).toBeNull()
  await user.click(clear())
  expect(document.activeElement).toBe(choose())
  expect(screen.queryByTestId('local-file-name')).toBeNull()
  expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
  expect(h.call).toHaveBeenCalledTimes(1)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('replaces filename controls without losing ordinary Unicode', async () => {
  setup()
  const user = userEvent.setup()
  const name = 'before\u0085\u061c\u200f\u2029\u202e\u2067\u2028😀.txt'
  await user.upload(choose(), file(name, 'fixture'))
  expect((await screen.findByTestId('local-file-name')).textContent).toBe('before�������😀.txt')
})

test('refuses invalid replacements and rejects oversized edits', async () => {
  setup()
  const user = userEvent.setup()
  await user.upload(choose(), file('keep.txt', 'before'))
  expect((await screen.findByTestId('local-file-name')).textContent).toBe('keep.txt')
  fireEvent.change(draft(), { target: { value: 'x'.repeat(20_001) } })
  expect(screen.getByRole('alert').textContent).toContain('The draft is limited')
  expect(draft().value).toBe('before')
  await user.upload(choose(), new File([new Uint8Array([0xc3, 0x28])], 'bad.txt'))
  expect((await screen.findByRole('alert')).textContent).toContain('Could not read')
  expect(screen.getByTestId('local-file-name').textContent).toBe('keep.txt')
  expect(draft().value).toBe('before')
})

test('clear, project changes, reconnect and close abort pending reads', async () => {
  const h = setup()
  const f = pauseReader()
  const upload = () => pick(file('late.txt', 'fixture'))

  upload()
  fireEvent.click(clear())
  await act(async () => f.reads[0]?.())
  expect(f.abort).toHaveBeenCalledTimes(1)
  expect(screen.queryByTestId('local-file-name')).toBeNull()

  upload()
  h.rerender(h.project(beta))
  h.rerender(h.project(alpha))
  await act(async () => f.reads[1]?.())
  expect(f.abort).toHaveBeenCalledTimes(2)
  expect(screen.queryByTestId('local-file-name')).toBeNull()

  upload()
  act(() => h.connection.setState({ status: 'connecting', attempt: 1 }, true))
  await act(async () => f.reads[2]?.())
  expect(f.abort).toHaveBeenCalledTimes(3)
  expect(screen.queryByTestId('local-file-name')).toBeNull()

  upload()
  h.unmount()
  await act(async () => f.reads[3]?.())
  expect(f.abort).toHaveBeenCalledTimes(4)
  expect(h.listeners.size).toBe(0)
})

test('a same-cycle popout and return cannot restore a pending file', async () => {
  const h = setup()
  const f = pauseReader()
  pick(file('late.txt', 'fixture'))
  act(() => h.move(true))
  expect(screen.queryByLabelText('Choose local text files')).toBeNull()
  expect(screen.getByText('Open Local file in the main workbench window.')).toBeTruthy()
  act(() => h.move(false))
  pick(file('late.txt', 'fixture'))
  act(() => {
    h.move(true)
    h.move(false)
  })
  await act(async () => f.reads.forEach((read) => read()))
  expect(f.abort).toHaveBeenCalledTimes(2)
  expect(screen.queryByTestId('local-file-name')).toBeNull()
})

test('a ready draft is released on reconnect and never restored in another project', async () => {
  const h = setup()
  const user = userEvent.setup()
  await user.upload(choose(), file('scope-only.txt', 'private fixture draft'))
  expect((await screen.findByTestId('local-file-name')).textContent).toBe('scope-only.txt')
  await user.click(screen.getByRole('button', { name: 'Compare draft' }))
  expect(screen.getByText('No line changes. The original file was not changed.')).toBeTruthy()
  const connected = h.connection.getState()
  act(() => h.connection.setState({ status: 'connecting', attempt: 1 }, true))
  act(() => h.connection.setState(connected, true))
  expect(document.activeElement).not.toBe(choose())
  h.rerender(h.project(beta))
  h.rerender(h.project(alpha))
  expect(screen.queryByTestId('local-file-name')).toBeNull()
  expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
  expect(screen.queryByTestId('local-file-diff')).toBeNull()
})

test('localizes empty file editing without English fallback', async () => {
  setup('ru')
  const strings = resources.ru.translation.panel.localFile
  const user = userEvent.setup()
  expect(strings.compare).toMatch(/\p{Script=Cyrillic}/u)
  expect(strings.download).toMatch(/\p{Script=Cyrillic}/u)
  await user.upload(screen.getByLabelText(strings.choose), file('empty.txt', ''))
  expect((await screen.findByTestId('local-file-name')).textContent).toBe('empty.txt')
  const localizedDraft = screen.getByRole('textbox', { name: strings.draft }) as HTMLTextAreaElement
  expect(localizedDraft.value).toBe('')
  expect(screen.getByRole('button', { name: strings.download })).toBeTruthy()
  await user.click(screen.getByRole('button', { name: strings.compare }))
  expect(screen.getByText(strings.noChanges)).toBeTruthy()
})

test('keeps independent drafts for duplicate filenames across picks, compare, reset and close', async () => {
  const h = setup()
  const user = userEvent.setup()
  await waitFor(() => expect(h.call).toHaveBeenCalledTimes(1))
  await user.upload(choose(), [file('same.txt', 'first'), file('same.txt', 'second')])
  const opened = () => screen.getByRole('combobox', { name: 'Open files' })
  await screen.findByRole('combobox', { name: 'Open files' })
  expect(h.markers.current()).toBeNull()
  expect(draft().value).toBe('first')
  fireEvent.change(draft(), { target: { value: 'draft one' } })
  await user.selectOptions(opened(), '1')
  expect(draft().value).toBe('second')
  expect(h.markers.current()).not.toBeNull()
  fireEvent.change(draft(), { target: { value: 'draft two' } })
  await user.click(screen.getByRole('button', { name: 'Compare draft' }))
  expect(screen.getByTestId('local-file-diff').textContent).toContain('− second')
  expect(screen.getByTestId('local-file-diff').textContent).not.toContain('first')
  await user.upload(choose(), file('third.txt', 'third'))
  await waitFor(() => expect(draft().value).toBe('third'))
  await user.selectOptions(opened(), '1')
  expect(draft().value).toBe('draft two')
  await user.click(screen.getByRole('button', { name: 'Reset draft' }))
  expect(draft().value).toBe('second')
  await user.click(screen.getByRole('button', { name: 'Close current file' }))
  expect(draft().value).toBe('third')
  expect((opened() as HTMLSelectElement).value).toBe('2')
  expect(document.activeElement).toBe(draft())
  await user.selectOptions(opened(), '0')
  expect(draft().value).toBe('draft one')
  expect(h.markers.current()).not.toBeNull()
  await user.click(clear())
  expect(h.markers.current()).toBeNull()
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(document.activeElement).toBe(choose())
  expect(h.call).toHaveBeenCalledTimes(1)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('refuses a whole invalid batch without replacing or partially adding to open drafts', async () => {
  setup()
  const user = userEvent.setup()
  await user.upload(choose(), file('keep.txt', 'saved only here'))
  await screen.findByTestId('local-file-name')
  await user.upload(choose(), [
    file('private.txt', 'not appended'),
    new File([new Uint8Array([255])], 'bad.txt'),
  ])
  await screen.findByRole('alert')
  expect(draft().value).toBe('saved only here')
  expect(screen.queryByRole('combobox')).toBeNull()
  await user.upload(
    choose(),
    Array.from({ length: 6 }, (_, i) => file(String(i), '')),
  )
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('up to 6 files'))
  expect(draft().value).toBe('saved only here')
})

test('a late picker response cannot enter a replacement project without a new click', async () => {
  const h = setup()
  const f = pauseReader()
  fireEvent.click(choose())
  h.rerender(h.project(beta))
  fireEvent.change(choose(), { target: { files: [file('stale.txt', 'not selected here')] } })
  expect(f.reads).toHaveLength(0)
  pick(file('one', 'a'), file('two', 'b'))
  await act(async () => f.reads[0]?.())
  expect(f.reads).toHaveLength(2)
  h.rerender(h.project(alpha))
  await act(async () => f.reads[1]?.())
  expect(screen.queryByTestId('local-file-name')).toBeNull()
  expect(f.abort).toHaveBeenCalledTimes(1)
})

test('cancelling the picker leaves all existing drafts and the active selection in place', async () => {
  setup()
  const user = userEvent.setup()
  await user.upload(choose(), [file('a', 'a'), file('b', 'b')])
  const switcher = await screen.findByRole('combobox', { name: 'Open files' })
  await user.selectOptions(switcher, '1')
  fireEvent.change(draft(), { target: { value: 'still here' } })
  fireEvent.click(choose())
  fireEvent(choose(), new Event('cancel', { bubbles: true }))
  expect(draft().value).toBe('still here')
  expect((switcher as HTMLSelectElement).value).toBe('1')
  expect(screen.queryByRole('alert')).toBeNull()
})

test('equal drafts receive distinct native editors; only close moves focus to the survivor', async () => {
  setup()
  const user = userEvent.setup()
  await user.upload(choose(), [file('same', 'only A'), file('same', 'equal')])
  const switcher = await screen.findByRole('combobox', { name: 'Open files' })
  const a = draft()
  fireEvent.change(a, { target: { value: 'equal' } })
  a.setSelectionRange(1, 3)
  switcher.focus()
  fireEvent.change(switcher, { target: { value: '1' } })
  const b = draft()
  expect(b.value).toBe('equal')
  expect(b).not.toBe(a)
  expect(a.isConnected).toBe(false)
  expect(document.activeElement).toBe(switcher)
  await user.click(screen.getByRole('button', { name: 'Close current file' }))
  const survivor = draft()
  expect(survivor.value).toBe('equal')
  expect(survivor).not.toBe(b)
  expect(survivor).not.toBe(a)
  expect(b.isConnected).toBe(false)
  expect(document.activeElement).toBe(survivor)
  await user.click(screen.getByRole('button', { name: 'Compare draft' }))
  expect(screen.getByTestId('local-file-diff').textContent).toContain('− only A')
})

test('downloads only the selected draft by keyboard without changing its diff or original', async () => {
  const h = setup()
  const user = userEvent.setup()
  const blobs: Blob[] = []
  const { create, revoke } = stubDraftUrls()
  create.mockImplementation((blob) => {
    blobs.push(blob as Blob)
    return 'blob:braskit-test-' + blobs.length
  })
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const download = () => screen.getByRole('button', { name: 'Download draft copy (.txt)' })
  expect(screen.queryByText('Download draft copy (.txt)')).toBeNull()
  await user.upload(choose(), [file('same.cmd', 'one'), file('same.cmd', 'two')])
  const switcher = await screen.findByRole('combobox', { name: 'Open files' })
  fireEvent.change(draft(), { target: { value: 'edited 😀\nfirst' } })
  await user.selectOptions(switcher, '1')
  fireEvent.change(draft(), { target: { value: '' } })
  await user.click(screen.getByRole('button', { name: 'Compare draft' }))
  const diff = screen.getByTestId('local-file-diff').textContent
  expect(click).not.toHaveBeenCalled()
  download().focus()
  await user.keyboard('{Enter}')
  expect(draft().value).toBe('')
  expect(screen.getByTestId('local-file-diff').textContent).toBe(diff)
  expect((switcher as HTMLSelectElement).selectedOptions[0]?.textContent).toContain('edited')
  await user.selectOptions(switcher, '0')
  await user.click(download())
  expect(await Promise.all(blobs.map((blob) => blob.text()))).toEqual(['', 'edited 😀\nfirst'])
  expect(blobs.every((blob) => blob.type === 'text/plain;charset=utf-8')).toBe(true)
  const links = click.mock.contexts as HTMLAnchorElement[]
  expect(links.map((link) => link.download)).toEqual(['braskit-draft.txt', 'braskit-draft.txt'])
  expect(links.map((link) => link.href)).toEqual(['blob:braskit-test-1', 'blob:braskit-test-2'])
  await waitFor(() =>
    expect(revoke.mock.calls).toEqual([['blob:braskit-test-1'], ['blob:braskit-test-2']]),
  )
  await user.click(screen.getByRole('button', { name: 'Reset draft' }))
  expect(draft().value).toBe('one')
  expect(h.call).toHaveBeenCalledTimes(1)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('a failed request leaves the text and comparison in place and can be tried again', async () => {
  setup()
  const user = userEvent.setup()
  const { create, revoke } = stubDraftUrls()
  create.mockReturnValue('blob:braskit-test')
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  click.mockImplementationOnce(() => {
    throw new Error('private fixture detail')
  })
  await user.upload(choose(), file('test.txt', 'a'))
  await screen.findByTestId('local-file-name')
  fireEvent.change(draft(), { target: { value: 'b' } })
  await user.click(screen.getByRole('button', { name: 'Compare draft' }))
  const download = screen.getByRole('button', { name: 'Download draft copy (.txt)' })
  await user.click(download)
  expect(screen.getByRole('alert').textContent).toBe(
    'Could not start the download. Your draft is still open.',
  )
  expect(screen.queryByText('private fixture detail')).toBeNull()
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:braskit-test')
  expect(draft().value).toBe('b')
  expect(screen.getByTestId('local-file-diff').textContent).toContain('+ b')
  await user.click(download)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(click).toHaveBeenCalledTimes(2)
  await waitFor(() => expect(revoke).toHaveBeenCalledTimes(2))
})

test('stale download gestures cannot export previously selected text', async () => {
  const h = setup()
  const user = userEvent.setup()
  const { create } = stubDraftUrls()
  async function open() {
    await user.upload(choose(), file('old.txt', 'old draft'))
    return screen.findByRole('button', { name: 'Download draft copy (.txt)' })
  }
  const detached = await open()
  act(() => {
    h.move(true)
    h.move(false)
    detached.click()
  })
  const disconnected = await open()
  act(() => {
    h.connection.setState({ status: 'connecting', attempt: 1 }, true)
    disconnected.click()
  })
  const previous = await open()
  h.rerender(h.project(beta))
  previous.click()
  const loading = await open()
  pauseReader()
  pick(file('next.txt', 'pending'))
  loading.click()
  expect(screen.queryByRole('button', { name: 'Download draft copy (.txt)' })).toBeNull()
  h.unmount()
  loading.click()
  expect(create).not.toHaveBeenCalled()
})
