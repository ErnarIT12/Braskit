import { flushSync } from 'react-dom'
import type { ClientSession } from '@braskit/client-core'
import { createI18n, resources } from '@braskit/i18n'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { AppProviders, WorkbenchProjectContext } from '../../providers.tsx'
import { DraftMarkersContext } from '../../project-switch/context.ts'
import { createDraftMarkers } from '../../project-switch/drafts.ts'
import { fakeProjectsSession, project as registeredProject } from '../projects/fake-session.ts'
import { ProjectSwitcher } from '../../project-switch/ProjectSwitcher.tsx'
import { ProjectSwitchContext } from '../../project-switch/use-project-switch.ts'
import { stubDraftUrls } from './download-test-urls.ts'
import { localFilePanel } from './LocalFilePanel.tsx'

const alpha = '00000000-0000-4000-8000-000000000001'
const beta = '00000000-0000-4000-8000-000000000002'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function setup(language: 'en' | 'ru' = 'en', withSwitcher = false, withRoute = false) {
  const markers = createDraftMarkers()
  const chosen = vi.fn()
  const fixture = fakeProjectsSession(
    withSwitcher || withRoute
      ? [registeredProject(alpha, 'Alpha'), registeredProject(beta, 'Beta')]
      : [],
  )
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
  const visibilityListeners = new Set<(visible: boolean) => void>()
  let visible = true
  const panelVisibility = {
    isVisible: () => visible,
    onChange(listener: (shown: boolean) => void) {
      visibilityListeners.add(listener)
      return () => void visibilityListeners.delete(listener)
    },
  }
  function show(shown: boolean) {
    visible = shown
    for (const listener of visibilityListeners) listener(shown)
  }
  function move(outside: boolean) {
    poppedOut = outside
    for (const listener of listeners) listener(outside)
  }
  let routeRevision = {}
  const project = (id: string) => {
    const revision = routeRevision
    return (
      <AppProviders i18n={i18n} session={session}>
        {withSwitcher && (
          <ProjectSwitcher client={session} value={id} markers={markers} choose={chosen} />
        )}
        <ProjectSwitchContext
          value={
            withRoute
              ? {
                  client: session,
                  value: id,
                  available: true,
                  permitsScope: () => routeRevision === revision,
                  cancelFrom() {},
                  requestRow() {},
                }
              : null
          }
        >
          <WorkbenchProjectContext value={id}>
            <DraftMarkersContext value={markers}>
              <Panel
                params={{}}
                panelId="local-file"
                api={{
                  setTitle() {},
                  close() {},
                  updateParams() {},
                  windowLocation,
                  panelVisibility,
                }}
              />
            </DraftMarkersContext>
          </WorkbenchProjectContext>
        </ProjectSwitchContext>
      </AppProviders>
    )
  }
  const view = render(project(alpha))
  return {
    ...fixture,
    markers,
    chosen,
    call,
    project,
    move,
    listeners,
    windowLocation,
    show,
    ...view,
    renewRoute() {
      routeRevision = {}
      view.rerender(project(alpha))
    },
  }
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

const find = () => screen.getByRole('button', { name: 'Find in draft' })
const search = () => screen.getByRole('textbox', { name: 'Find literal text' }) as HTMLInputElement
const replacement = () => screen.getByRole('textbox', { name: 'Replace with' })
const replaceMatch = () =>
  screen.getByRole('button', { name: 'Replace selected match' }) as HTMLButtonElement
const nextMatch = () => screen.getByRole('button', { name: 'Next match' })
const prevMatch = () => screen.getByRole('button', { name: 'Previous match' })
const selectedRange = () => [draft().selectionStart, draft().selectionEnd]
async function openFind(query: string, text: string) {
  await userEvent.click(find())
  expect(document.activeElement).toBe(search())
  expect(search().maxLength).toBe(256)
  expect(replacement()).toHaveProperty('maxLength', 256)
  fireEvent.change(search(), { target: { value: query } })
  fireEvent.change(replacement(), { target: { value: text } })
}

test('find and replace navigates exact literal matches, preserves other raw line endings and downloads only the active draft', async () => {
  const h = setup()
  const user = userEvent.setup()
  const raw = 'foo\r\n😀 foo\rFoo'
  const { create } = stubDraftUrls()
  const blobs: Blob[] = []
  create.mockImplementation((blob) => {
    blobs.push(blob as Blob)
    return 'blob:fixture'
  })
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await user.upload(choose(), [file('same.txt', raw), file('same.txt', 'foo other')])
  const switcher = await screen.findByRole('combobox', { name: 'Open files' })
  const input = draft()
  input.focus()
  input.setSelectionRange(0, 0)
  await user.keyboard('{Control>}f{/Control}')
  expect(document.activeElement).toBe(search())
  expect(
    screen.getByText('Enter literal text (case-sensitive). Matches do not overlap.'),
  ).toBeTruthy()
  fireEvent.change(search(), { target: { value: 'foo' } })
  fireEvent.change(replacement(), { target: { value: 'bar' } })
  expect(screen.getByText('Matches: 2')).toBeTruthy()
  expect(replaceMatch().disabled).toBe(true)
  search().focus()
  await user.keyboard('{Enter}')
  expect(document.activeElement).toBe(input)
  expect(selectedRange()).toEqual([0, 3])
  expect(screen.getByText('Match 1 of 2')).toBeTruthy()
  await user.click(prevMatch())
  expect(selectedRange()).toEqual([7, 10])
  expect(screen.getByText('Match 2 of 2')).toBeTruthy()
  await user.click(nextMatch())
  expect(selectedRange()).toEqual([0, 3])
  await user.click(prevMatch())
  await user.click(replaceMatch())
  expect(draft().value).toBe('foo\n😀 bar\nFoo')
  expect(h.markers.current()).not.toBeNull()
  expect(screen.getByText('Replaced one match in this draft.')).toBeTruthy()
  expect(replaceMatch().disabled).toBe(true)
  expect(document.activeElement).toBe(input)
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('textbox', { name: 'Find literal text' })).toBeNull()
  expect(document.activeElement).toBe(input)
  await user.click(screen.getByRole('button', { name: 'Compare draft' }))
  expect(screen.getByTestId('local-file-diff').textContent).toContain('+ 😀 bar')
  await user.click(screen.getByRole('button', { name: 'Download draft copy (.txt)' }))
  expect(click).toHaveBeenCalledTimes(1)
  expect(await blobs[0]!.text()).toBe('foo\r\n😀 bar\rFoo')
  await user.selectOptions(switcher, '1')
  expect(draft().value).toBe('foo other')
  expect(screen.queryByRole('textbox', { name: 'Find literal text' })).toBeNull()
  await user.selectOptions(switcher, '0')
  expect(draft().value).toBe('foo\n😀 bar\nFoo')
  await user.click(screen.getByRole('button', { name: 'Reset draft' }))
  expect(draft().value).toBe('foo\n😀 foo\nFoo')
  expect(h.markers.current()).toBeNull()
  expect(h.call).toHaveBeenCalledTimes(1)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test.each(['selection', 'query', 'input', 'edit', 'file', 'project', 'reconnect', 'dock'] as const)(
  'a stale replacement cannot edit the old match after %s changes',
  async (event) => {
    const h = setup()
    const user = userEvent.setup()
    await user.upload(choose(), [file('same.txt', 'foo foo'), file('same.txt', 'foo other')])
    const switcher = await screen.findByRole('combobox', { name: 'Open files' })
    const input = draft()
    input.setSelectionRange(0, 0)
    await openFind('foo', 'bar')
    await user.click(nextMatch())
    const stale = replaceMatch()
    expect(stale.disabled).toBe(false)
    const link = h.connection.getState()
    act(() => {
      if (event === 'selection') input.setSelectionRange(4, 7)
      else if (event === 'query') fireEvent.change(search(), { target: { value: 'other' } })
      else if (event === 'input')
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          replacement(),
          'unseen',
        )
      else if (event === 'edit') fireEvent.change(input, { target: { value: 'manual foo' } })
      else if (event === 'file') fireEvent.change(switcher, { target: { value: '1' } })
      else if (event === 'project') h.rerender(h.project(beta))
      else if (event === 'reconnect') {
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(link, true)
      } else {
        h.move(true)
        h.move(false)
      }
      stale.click()
    })
    if (event === 'project' || event === 'reconnect' || event === 'dock') {
      expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
      expect(h.markers.current()).toBeNull()
    } else if (event === 'edit') expect(draft().value).toBe('manual foo')
    else if (event === 'file') {
      expect(draft().value).toBe('foo other')
      expect(screen.queryByRole('textbox', { name: 'Find literal text' })).toBeNull()
      await user.selectOptions(switcher, '0')
      expect(draft().value).toBe('foo foo')
    } else expect(draft().value).toBe('foo foo')
    expect(h.dispatch).not.toHaveBeenCalled()
  },
)

test('empty, case-mismatched and oversized replacement have explicit bounded behavior', async () => {
  const h = setup()
  const user = userEvent.setup()
  const original = 'x'.repeat(19999) + 'A'
  await user.upload(choose(), file('limit.txt', original))
  await screen.findByTestId('local-file-name')
  await openFind('a', 'aa')
  expect(screen.getByText('No matches in this draft.')).toBeTruthy()
  expect(nextMatch()).toHaveProperty('disabled', true)
  fireEvent.change(search(), { target: { value: 'A' } })
  await user.click(nextMatch())
  await user.click(replaceMatch())
  expect(
    screen.getByText('Replacement would exceed the local draft limits. Nothing changed.'),
  ).toBeTruthy()
  expect(draft().value).toBe(original)
  expect(h.markers.current()).toBeNull()
  fireEvent.change(replacement(), { target: { value: '' } })
  await user.click(replaceMatch())
  expect(draft().value).toBe('x'.repeat(19999))
  expect(h.markers.current()).not.toBeNull()
})

test('deleting a match cannot combine two unselected line breaks or alter the raw download', async () => {
  const h = setup()
  const user = userEvent.setup()
  const raw = 'A\rfoo\nB'
  const { create } = stubDraftUrls()
  const blobs: Blob[] = []
  create.mockImplementation((blob) => {
    blobs.push(blob as Blob)
    return 'blob:fixture'
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await user.upload(choose(), file('mixed.txt', raw))
  await screen.findByTestId('local-file-name')
  await openFind('foo', '')
  await user.click(nextMatch())
  expect(selectedRange()).toEqual([2, 5])
  await user.click(replaceMatch())
  expect(
    screen.getByText('Replacement would combine adjacent line breaks. Nothing changed.'),
  ).toBeTruthy()
  expect(draft().value).toBe('A\nfoo\nB')
  expect(h.markers.current()).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Compare draft' }))
  expect(screen.getByText('No line changes. The original file was not changed.')).toBeTruthy()
  await user.click(screen.getByRole('button', { name: 'Download draft copy (.txt)' }))
  expect(await blobs[0]!.text()).toBe(raw)
  fireEvent.change(replacement(), { target: { value: 'bar' } })
  await user.click(replaceMatch())
  expect(draft().value).toBe('A\nbar\nB')
  expect(h.markers.current()).not.toBeNull()
  await user.click(screen.getByRole('button', { name: 'Download draft copy (.txt)' }))
  expect(await blobs[1]!.text()).toBe('A\rbar\nB')
  expect(h.call).toHaveBeenCalledTimes(1)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('find and replace controls are localized and previous can be chosen by keyboard', async () => {
  setup('ru')
  const strings = resources.ru.translation.panel.localFile
  const user = userEvent.setup()
  await user.upload(screen.getByLabelText(strings.choose), file('fixture', 'a a'))
  await screen.findByTestId('local-file-name')
  expect(screen.getByRole('checkbox', { name: strings.wrapLongLines })).toHaveProperty(
    'checked',
    true,
  )
  expect(screen.getByRole('button', { name: strings.indent.duplicate })).toBeTruthy()
  const input = screen.getByRole('textbox', { name: strings.draft }) as HTMLTextAreaElement
  input.setSelectionRange(0, 0)
  fireEvent.keyDown(input, { key: '\u0430', code: 'KeyF', ctrlKey: true })
  const query = screen.getByRole('textbox', { name: strings.find.query })
  expect(document.activeElement).toBe(query)
  await user.type(query, 'a')
  await user.keyboard('{Shift>}{Enter}{/Shift}')
  expect([input.selectionStart, input.selectionEnd]).toEqual([2, 3])
  expect(
    screen.getByText(strings.find.position.replace('{{index}}', '2').replace('{{count}}', '2')),
  ).toBeTruthy()
  expect(screen.queryByText('Previous match')).toBeNull()
})

test('replacement arms the actual workbench guard before a clean same-batch project switch', async () => {
  const h = setup('en', true)
  const user = userEvent.setup()
  await user.upload(choose(), file('fixture', 'foo'))
  await screen.findByTestId('local-file-name')
  await openFind('foo', 'bar')
  await user.click(nextMatch())
  const replace = replaceMatch()
  const selector = screen.getByRole('combobox', { name: 'Workbench project' })
  expect(h.markers.current()).toBeNull()
  act(() => {
    replace.click()
    expect(h.markers.current()).not.toBeNull()
    fireEvent.change(selector, { target: { value: beta } })
  })
  expect(h.chosen).not.toHaveBeenCalled()
  expect(screen.getByRole('alertdialog')).toBeTruthy()
  await user.click(screen.getByRole('button', { name: 'Stay here' }))
  expect(draft().value).toBe('bar')
  expect(h.markers.current()).not.toBeNull()
  expect(h.chosen).not.toHaveBeenCalled()
})

test('an accepted replacement invalidates an already-dirty pending discard before React commits', async () => {
  const h = setup('en', true)
  const user = userEvent.setup()
  await user.upload(choose(), file('fixture', 'foo'))
  await screen.findByTestId('local-file-name')
  fireEvent.change(draft(), { target: { value: 'foo foo' } })
  draft().setSelectionRange(0, 0)
  await openFind('foo', 'bar')
  await user.click(nextMatch())
  expect(selectedRange()).toEqual([0, 3])
  const replace = replaceMatch()
  const selector = screen.getByRole('combobox', { name: 'Workbench project' })
  const before = h.markers.current()
  expect(before).not.toBeNull()
  fireEvent.change(selector, { target: { value: beta } })
  const discard = screen.getByRole('button', { name: 'Discard and switch' })
  act(() => {
    expect(replace.isConnected).toBe(true)
    replace.click()
    expect(h.markers.current()).not.toBe(before)
    discard.click()
  })
  expect(h.chosen).not.toHaveBeenCalled()
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(draft().value).toBe('bar foo')
  expect(h.markers.current()).not.toBeNull()
})

test('same-batch stale file selection cannot overwrite the accepted local edit', async () => {
  const h = setup()
  const user = userEvent.setup()
  await user.upload(choose(), [file('same', 'foo'), file('same', 'other')])
  const switcher = await screen.findByRole('combobox', { name: 'Open files' })
  await openFind('foo', 'bar')
  await user.click(nextMatch())
  const replace = replaceMatch()
  act(() => {
    replace.click()
    fireEvent.change(switcher, { target: { value: '1' } })
  })
  expect(draft().value).toBe('bar')
  expect((switcher as HTMLSelectElement).value).toBe('0')
  expect(h.markers.current()).not.toBeNull()
  await user.selectOptions(switcher, '1')
  expect(draft().value).toBe('other')
  expect(h.markers.current()).not.toBeNull()
  await user.selectOptions(switcher, '0')
  expect(draft().value).toBe('bar')
  await user.click(screen.getByRole('button', { name: 'Reset draft' }))
  expect(draft().value).toBe('foo')
  expect(h.markers.current()).toBeNull()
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

const draftSearchInput = () =>
  screen.getByRole('textbox', { name: 'Search literal text in open drafts' })
const openSearchHit = (number: number, line: number, column: number) =>
  screen.getByRole('button', {
    name: new RegExp(`^${number}\\. same\\.txt · Line ${line}, column ${column}`),
  })

async function searchDrafts(query: string) {
  await userEvent.click(screen.getByRole('button', { name: 'Search open drafts' }))
  expect(document.activeElement).toBe(draftSearchInput())
  fireEvent.change(draftSearchInput(), { target: { value: query } })
}

test('an open-draft hit selects its exact draft and text even with duplicate names without editing or sending', async () => {
  const h = setup()
  const user = userEvent.setup()
  const raw = 'line\r\n😀 foo\rfoo'
  const { create } = stubDraftUrls()
  const blobs: Blob[] = []
  create.mockImplementation((blob) => {
    blobs.push(blob as Blob)
    return 'blob:fixture'
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await user.upload(choose(), [file('same.txt', 'alpha foo'), file('same.txt', raw)])
  const switcher = await screen.findByRole('combobox', { name: 'Open files' })
  fireEvent.change(draft(), { target: { value: 'manual foo' } })
  const dirty = h.markers.current()
  expect(dirty).not.toBeNull()
  await searchDrafts('foo')
  expect(screen.getByText('Matches: 3')).toBeTruthy()

  await user.click(openSearchHit(2, 2, 4))
  expect((switcher as HTMLSelectElement).value).toBe('1')
  expect(document.activeElement).toBe(draft())
  expect(draft().value).toBe('line\n😀 foo\nfoo')
  expect(selectedRange()).toEqual([8, 11])
  expect(draft().value.slice(draft().selectionStart, draft().selectionEnd)).toBe('foo')
  expect(h.markers.current()).toBe(dirty)
  await user.click(screen.getByRole('button', { name: 'Download draft copy (.txt)' }))
  expect(await blobs[0]!.text()).toBe(raw)

  await user.click(openSearchHit(1, 1, 8))
  expect((switcher as HTMLSelectElement).value).toBe('0')
  expect(draft().value).toBe('manual foo')
  expect(selectedRange()).toEqual([7, 10])
  await user.click(screen.getByRole('button', { name: 'Close draft search' }))
  expect(screen.queryByRole('region', { name: 'Open draft search' })).toBeNull()
  expect(document.activeElement).toBe(draft())
  expect(selectedRange()).toEqual([7, 10])
  expect(h.call).toHaveBeenCalledTimes(1)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test.each(['query', 'input', 'edit', 'file', 'clear', 'project', 'reconnect', 'dock'] as const)(
  'stale cross-draft hits cannot navigate after %s changes',
  async (event) => {
    const h = setup()
    const user = userEvent.setup()
    await user.upload(choose(), [
      file('same.txt', 'alpha foo'),
      file('same.txt', 'beta foo'),
      file('same.txt', 'gamma'),
    ])
    const switcher = await screen.findByRole('combobox', { name: 'Open files' })
    await searchDrafts('foo')
    const stale = openSearchHit(2, 1, 6)
    const current = h.connection.getState()
    act(() => {
      if (event === 'query') fireEvent.change(draftSearchInput(), { target: { value: 'gamma' } })
      else if (event === 'input')
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          draftSearchInput(),
          'gamma',
        )
      else if (event === 'edit') fireEvent.change(draft(), { target: { value: 'updated foo' } })
      else if (event === 'file') fireEvent.change(switcher, { target: { value: '2' } })
      else if (event === 'clear') clear().click()
      else if (event === 'project') h.rerender(h.project(beta))
      else if (event === 'reconnect') {
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(current, true)
      } else {
        h.move(true)
        h.move(false)
      }
      stale.click()
    })
    if (event === 'clear' || event === 'project' || event === 'reconnect' || event === 'dock') {
      expect(screen.queryByRole('region', { name: 'Open draft search' })).toBeNull()
      expect(screen.queryByTestId('local-file-name')).toBeNull()
    } else if (event === 'file') {
      expect(draft().value).toBe('gamma')
      expect((switcher as HTMLSelectElement).value).toBe('2')
    } else {
      expect(draft().value).toBe(event === 'edit' ? 'updated foo' : 'alpha foo')
      expect((switcher as HTMLSelectElement).value).toBe('0')
    }
    if (event === 'edit' || event === 'file') {
      // Even a React commit between gestures must not silently rebind the old hit node.
      expect(stale.isConnected).toBe(false)
      const fresh = openSearchHit(2, 1, 6)
      expect(fresh).not.toBe(stale)
      stale.click()
      expect(draft().value).toBe(event === 'edit' ? 'updated foo' : 'gamma')
      await user.click(fresh)
      expect(draft().value).toBe('beta foo')
      expect(selectedRange()).toEqual([5, 8])
    }
    expect(h.dispatch).not.toHaveBeenCalled()
  },
)

test('draft search cap, updates after edits, and does not interfere with Find in draft', async () => {
  const h = setup()
  const user = userEvent.setup()
  await user.upload(choose(), [file('same.txt', 'x '.repeat(80)), file('same.txt', 'x')])
  await screen.findByRole('combobox', { name: 'Open files' })
  await searchDrafts('x')
  expect(screen.getByText('Showing the first 80 matches. More matches exist.')).toBeTruthy()
  expect(screen.getAllByRole('button', { name: /^1\. same\.txt · Line/ })).toHaveLength(80)
  fireEvent.change(draft(), { target: { value: 'changed' } })
  expect(screen.getByText('Matches: 1')).toBeTruthy()
  await user.click(openSearchHit(2, 1, 1))
  expect(selectedRange()).toEqual([0, 1])
  await user.click(screen.getByRole('button', { name: 'Close draft search' }))
  await openFind('x', 'y')
  await user.click(nextMatch())
  await user.click(replaceMatch())
  expect(draft().value).toBe('y')
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('open draft search uses translated labels and Escape returns to the active draft', async () => {
  setup('ru')
  const strings = resources.ru.translation.panel.localFile
  const user = userEvent.setup()
  await user.upload(screen.getByLabelText(strings.choose), file('fixture', 'a a'))
  await screen.findByTestId('local-file-name')
  await user.click(screen.getByRole('button', { name: strings.search.open }))
  const input = screen.getByRole('textbox', { name: strings.search.query })
  expect(document.activeElement).toBe(input)
  await user.type(input, 'a')
  expect(screen.getByText(strings.search.count.replace('{{count}}', '2'))).toBeTruthy()
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('region', { name: strings.search.group })).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: strings.draft }))
})

test.each(['project', 'reconnect', 'dock'] as const)(
  'an accepted cross-draft jump is retired before its destination commits after %s',
  async (event) => {
    const h = setup()
    const user = userEvent.setup()
    await user.upload(choose(), [file('same.txt', 'old'), file('same.txt', 'old foo')])
    await screen.findByRole('combobox', { name: 'Open files' })
    await searchDrafts('foo')
    const hit = openSearchHit(2, 1, 5)
    const connection = h.connection.getState()
    act(() => {
      hit.click()
      if (event === 'project') h.rerender(h.project(beta))
      else if (event === 'reconnect') {
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(connection, true)
      } else {
        h.move(true)
        h.move(false)
      }
    })
    expect(screen.queryByRole('region', { name: 'Open draft search' })).toBeNull()
    expect(screen.queryByTestId('local-file-name')).toBeNull()
    await user.upload(choose(), file('same.txt', 'new foo'))
    await screen.findByTestId('local-file-name')
    const input = draft()
    input.setSelectionRange(0, 0)
    hit.click()
    expect(input.value).toBe('new foo')
    expect(selectedRange()).toEqual([0, 0])
    expect(screen.queryByRole('region', { name: 'Open draft search' })).toBeNull()
    expect(h.dispatch).not.toHaveBeenCalled()
  },
)

test('ordinary typing and new lines preserve the original uniform CRLF in downloaded text', async () => {
  const h = setup()
  const user = userEvent.setup()
  const original = 'one\r\n😀 b\r\nlast'
  const source = file('ordinary.txt', original)
  const blobs: Blob[] = []
  const { create } = stubDraftUrls()
  create.mockImplementation((blob) => {
    blobs.push(blob as Blob)
    return 'blob:ordinary'
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await user.upload(choose(), source)
  await screen.findByTestId('local-file-name')
  const input = draft()
  input.focus()
  input.setSelectionRange(7, 8)
  await user.keyboard('B')
  expect(input.value).toBe('one\n😀 B\nlast')
  input.setSelectionRange(input.value.length, input.value.length)
  await user.keyboard('{Enter}more')
  expect(input.value).toBe('one\n😀 B\nlast\nmore')
  expect(h.markers.current()).not.toBeNull()
  await user.click(screen.getByRole('button', { name: 'Compare draft' }))
  expect(screen.getByTestId('local-file-diff').textContent).toContain('+ 😀 B')
  await user.click(screen.getByRole('button', { name: 'Download draft copy (.txt)' }))
  expect(await blobs[0]!.text()).toBe('one\r\n😀 B\r\nlast\r\nmore')
  expect(await source.text()).toBe(original)
  expect(h.call).toHaveBeenCalledTimes(1)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('ordinary mixed-ending edits can change only line endings and comparison reports it truthfully', async () => {
  const h = setup()
  const user = userEvent.setup()
  const original = 'A\r\nB\rC'
  const source = file('mixed.txt', original)
  const blobs: Blob[] = []
  const { create } = stubDraftUrls()
  create.mockImplementation((blob) => {
    blobs.push(blob as Blob)
    return 'blob:mixed'
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await user.upload(choose(), source)
  await screen.findByTestId('local-file-name')
  const input = draft()
  input.focus()
  input.setSelectionRange(1, 2)
  await user.keyboard('{Backspace}')
  expect(input.value).toBe('AB\nC')
  input.setSelectionRange(1, 1)
  await user.keyboard('{Enter}')
  expect(input.value).toBe('A\nB\nC')
  expect(h.markers.current()).not.toBeNull()
  await user.click(screen.getByRole('button', { name: 'Compare draft' }))
  expect(
    screen.getByText(
      'The displayed lines are identical, but line endings differ in the draft copy. The original file was not changed.',
    ),
  ).toBeTruthy()
  expect(screen.queryByText('No line changes. The original file was not changed.')).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Download draft copy (.txt)' }))
  expect(await blobs[0]!.text()).toBe('A\nB\rC')
  expect(await source.text()).toBe(original)
  expect(h.call).toHaveBeenCalledTimes(1)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('ordinary deletion refuses a bare-CR/LF fusion without altering the raw draft', async () => {
  const h = setup()
  const user = userEvent.setup()
  const original = 'A\rX\nB'
  const source = file('fusion.txt', original)
  const blobs: Blob[] = []
  const { create } = stubDraftUrls()
  create.mockImplementation((blob) => {
    blobs.push(blob as Blob)
    return 'blob:fusion'
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await user.upload(choose(), source)
  await screen.findByTestId('local-file-name')
  const input = draft()
  input.focus()
  input.setSelectionRange(2, 3)
  await user.keyboard('{Backspace}')
  expect(screen.getByRole('alert').textContent).toBe(
    'This edit would combine distinct line breaks. Nothing changed.',
  )
  expect(input.value).toBe('A\nX\nB')
  expect(h.markers.current()).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Download draft copy (.txt)' }))
  expect(await blobs[0]!.text()).toBe(original)
  expect(await source.text()).toBe(original)
  expect(h.call).toHaveBeenCalledTimes(1)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('a dock roundtrip during ordinary draft admission cannot restore a retired file', async () => {
  const h = setup()
  const user = userEvent.setup()
  await user.upload(choose(), file('retired.txt', 'a\r\nb'))
  await screen.findByTestId('local-file-name')
  const input = draft()
  const original = h.windowLocation.isPoppedOut
  let checks = 0
  const spy = vi.spyOn(h.windowLocation, 'isPoppedOut').mockImplementation(() => {
    if (++checks === 4) {
      h.move(true)
      h.move(false)
    }
    return original()
  })
  fireEvent.change(input, { target: { value: 'a\nB' } })
  expect(checks).toBeGreaterThanOrEqual(4)
  spy.mockRestore()
  expect(screen.queryByTestId('local-file-name')).toBeNull()
  expect(screen.queryByRole('textbox', { name: 'Local draft' })).toBeNull()
  expect(h.markers.current()).toBeNull()
  await user.upload(choose(), file('fresh.txt', 'fresh'))
  expect((await screen.findByTestId('local-file-name')).textContent).toBe('fresh.txt')
  expect(draft().value).toBe('fresh')
})

test('Go to position tracks real caret and selection, refuses a surrogate split, and does not edit', async () => {
  const h = setup()
  const user = userEvent.setup()
  const raw = 'first\r\n😀\tlast\r\n'
  const { create } = stubDraftUrls()
  const blobs: Blob[] = []
  create.mockImplementation((blob) => {
    blobs.push(blob as Blob)
    return 'blob:position'
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await user.upload(choose(), file('position.txt', raw))
  await screen.findByTestId('local-file-name')
  const input = draft()
  const status = () => screen.getByRole('status', { name: 'Draft position' })
  expect(status().textContent).toBe('Focus the draft to see its position.')
  act(() => {
    input.focus()
    input.setSelectionRange(6, 9)
    fireEvent.select(input)
    fireEvent(document, new Event('selectionchange'))
  })
  await waitFor(() =>
    expect(status().textContent).toBe('Selection 2:1 to 2:4 (end exclusive, UTF-16)'),
  )
  await user.click(screen.getByRole('button', { name: 'Go to position' }))
  const form = screen.getByRole('form', { name: 'Go to draft position' })
  const line = screen.getByRole('textbox', { name: 'Line' }) as HTMLInputElement
  const column = screen.getByRole('textbox', { name: 'Column (UTF-16)' }) as HTMLInputElement
  expect(document.activeElement).toBe(line)
  expect(line.value).toBe('2')
  expect(column.value).toBe('1')
  expect(status().textContent).toBe('Focus the draft to see its position.')
  await user.clear(column)
  await user.type(column, '2')
  await user.click(screen.getByRole('button', { name: 'Go' }))
  expect(screen.getByRole('alert').textContent).toBe(
    'Choose an existing line and a valid column. Nothing changed.',
  )
  expect([input.selectionStart, input.selectionEnd]).toEqual([6, 9])
  await user.clear(column)
  await user.type(column, '3')
  fireEvent.compositionStart(column)
  fireEvent.submit(form)
  expect(form.isConnected).toBe(true)
  fireEvent.compositionEnd(column)
  await user.keyboard('{Enter}')
  expect(screen.queryByRole('form', { name: 'Go to draft position' })).toBeNull()
  expect(document.activeElement).toBe(input)
  expect([input.selectionStart, input.selectionEnd]).toEqual([8, 8])
  await waitFor(() => expect(status().textContent).toBe('Line 2, column 3 (UTF-16)'))
  fireEvent.keyDown(input, { code: 'KeyG', key: '\u043f', ctrlKey: true })
  expect(screen.getByRole('form', { name: 'Go to draft position' })).toBeTruthy()
  await user.keyboard('{Escape}')
  expect(document.activeElement).toBe(input)
  expect([input.selectionStart, input.selectionEnd]).toEqual([8, 8])
  await user.click(screen.getByRole('button', { name: 'Find in draft' }))
  expect(screen.getByRole('button', { name: 'Go to position' })).toHaveProperty('disabled', true)
  await user.keyboard('{Escape}')
  expect(screen.getByRole('button', { name: 'Go to position' })).toHaveProperty('disabled', false)
  expect(input.value).toBe('first\n😀\tlast\n')
  expect(h.markers.current()).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Download draft copy (.txt)' }))
  expect(await blobs[0]!.text()).toBe(raw)
  expect(h.call).toHaveBeenCalledTimes(1)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test.each(['visibility', 'page', 'selection', 'edit', 'file', 'reconnect', 'dock'] as const)(
  'a retired Go gesture cannot navigate after %s changes',
  async (event) => {
    const h = setup()
    const user = userEvent.setup()
    await user.upload(choose(), [file('one.txt', 'abc\r\ndef'), file('two.txt', 'xyz')])
    const switcher = await screen.findByRole('combobox', { name: 'Open files' })
    const input = draft()
    act(() => {
      input.focus()
      input.setSelectionRange(0, 0)
      fireEvent.select(input)
    })
    const oldOpen = screen.getByRole('button', { name: 'Go to position' })
    await user.click(oldOpen)
    const form = screen.getByRole('form', { name: 'Go to draft position' })
    const line = screen.getByRole('textbox', { name: 'Line' })
    await user.clear(line)
    await user.type(line, '2')
    const connection = h.connection.getState()
    act(() => {
      if (event === 'visibility') {
        h.show(false)
        h.show(true)
      } else if (event === 'page') {
        window.dispatchEvent(new Event('pagehide'))
        window.dispatchEvent(new Event('pageshow'))
      } else if (event === 'selection') {
        input.setSelectionRange(1, 1)
        fireEvent(document, new Event('selectionchange'))
        input.setSelectionRange(0, 0)
      } else if (event === 'edit') fireEvent.change(input, { target: { value: 'edited' } })
      else if (event === 'file') fireEvent.change(switcher, { target: { value: '1' } })
      else if (event === 'reconnect') {
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(connection, true)
      } else {
        h.move(true)
        h.move(false)
      }
      fireEvent.submit(form)
      expect(input.selectionStart).not.toBe(4)
    })
    expect(form.isConnected).toBe(false)
    fireEvent.click(oldOpen)
    fireEvent.submit(form)
    expect(screen.queryByRole('form', { name: 'Go to draft position' })).toBeNull()
    if (event === 'visibility' || event === 'page' || event === 'selection') {
      expect(draft().value).toBe('abc\ndef')
      const fresh = screen.getByRole('button', { name: 'Go to position' })
      expect(fresh).not.toBe(oldOpen)
      await user.click(fresh)
      expect(screen.getByRole('form', { name: 'Go to draft position' })).toBeTruthy()
      await user.click(screen.getByRole('button', { name: 'Cancel' }))
    }
    expect(h.dispatch).not.toHaveBeenCalled()
  },
)

test('a restored route requires a fresh position gesture after registration changes', async () => {
  const h = setup('en', false, true)
  const user = userEvent.setup()
  await user.upload(choose(), file('route.txt', 'abc\r\ndef'))
  await screen.findByTestId('local-file-name')
  const input = draft()
  input.focus()
  input.setSelectionRange(0, 0)
  const oldOpen = screen.getByRole('button', { name: 'Go to position' })
  await user.click(oldOpen)
  const form = screen.getByRole('form', { name: 'Go to draft position' })
  const line = screen.getByRole('textbox', { name: 'Line' })
  await user.clear(line)
  await user.type(line, '2')
  act(() => {
    h.confirm({ remove: [alpha] })
    h.confirm({ upsert: [registeredProject(alpha, 'Alpha')] })
    h.renewRoute()
    fireEvent.submit(form)
  })
  expect(input.selectionStart).toBe(0)
  expect(form.isConnected).toBe(false)
  fireEvent.click(oldOpen)
  expect(screen.queryByRole('form', { name: 'Go to draft position' })).toBeNull()
  const fresh = screen.getByRole('button', { name: 'Go to position' })
  expect(fresh).not.toBe(oldOpen)
  await user.click(fresh)
  expect(screen.getByRole('form', { name: 'Go to draft position' })).toBeTruthy()
})

test('a retired position gesture cannot use a native selection method from an obsolete panel', async () => {
  const h = setup()
  const user = userEvent.setup()
  await user.upload(choose(), file('position-scope.txt', 'abc\r\ndef'))
  await screen.findByTestId('local-file-name')
  const input = draft()
  input.focus()
  input.setSelectionRange(0, 0)
  await user.click(screen.getByRole('button', { name: 'Go to position' }))
  const form = screen.getByRole('form', { name: 'Go to draft position' })
  const line = screen.getByRole('textbox', { name: 'Line' })
  await user.clear(line)
  await user.type(line, '2')
  const native = input.setSelectionRange
  const calls = vi.fn((start: number, end: number) => native.call(input, start, end))
  let obtained = false
  Object.defineProperty(input, 'setSelectionRange', {
    configurable: true,
    get() {
      obtained = true
      h.show(false)
      h.show(true)
      return calls
    },
  })
  try {
    fireEvent.submit(form)
    expect(obtained).toBe(true)
    expect(calls).not.toHaveBeenCalled()
    expect(input.selectionStart).toBe(0)
  } finally {
    Reflect.deleteProperty(input, 'setSelectionRange')
  }
  expect(screen.queryByRole('form', { name: 'Go to draft position' })).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Go to position' }))
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(draft().value).toBe('abc\ndef')
  expect(h.markers.current()).toBeNull()
})

test('Go does not move the caret when focus remains on another control', async () => {
  const h = setup()
  const user = userEvent.setup()
  await user.upload(choose(), file('focus.txt', 'abc\r\ndef'))
  await screen.findByTestId('local-file-name')
  const input = draft()
  input.focus()
  input.setSelectionRange(0, 0)
  await user.click(screen.getByRole('button', { name: 'Go to position' }))
  const form = screen.getByRole('form', { name: 'Go to draft position' })
  const line = screen.getByRole('textbox', { name: 'Line' })
  await user.clear(line)
  await user.type(line, '2')
  const attempted = vi.spyOn(input, 'focus').mockImplementation(() => {
    line.focus()
  })
  const select = vi.spyOn(input, 'setSelectionRange')
  fireEvent.submit(form)
  expect(attempted).toHaveBeenCalledOnce()
  expect(select).not.toHaveBeenCalled()
  expect(input.selectionStart).toBe(0)
  expect(draft().value).toBe('abc\ndef')
  expect(h.markers.current()).toBeNull()
})

test('line indent/outdent acts on the exact selected lines and restores the native range and raw endings', async () => {
  const h = setup()
  const user = userEvent.setup()
  const raw = 'one\r\n  two\r\tthree\nlast'
  const blobs: Blob[] = []
  const { create } = stubDraftUrls()
  create.mockImplementation((blob) => {
    blobs.push(blob as Blob)
    return 'blob:indent'
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await user.upload(choose(), file('indent.txt', raw))
  await screen.findByTestId('local-file-name')
  const input = draft()
  act(() => {
    input.focus()
    input.setSelectionRange(1, 17, 'backward')
    fireEvent.select(input)
  })
  await user.click(screen.getByRole('button', { name: 'Indent lines' }))
  expect(input.value).toBe('  one\n    two\n  \tthree\nlast')
  expect(document.activeElement).toBe(input)
  expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([
    3,
    23,
    'backward',
  ])
  expect(h.markers.current()).not.toBeNull()
  await user.click(screen.getByRole('button', { name: 'Download draft copy (.txt)' }))
  expect(await blobs[0]!.text()).toBe('  one\r\n    two\r  \tthree\nlast')
  await user.click(screen.getByRole('button', { name: 'Outdent lines' }))
  expect(input.value).toBe('one\n  two\n\tthree\nlast')
  expect(document.activeElement).toBe(input)
  expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([
    1,
    17,
    'backward',
  ])
  expect(h.markers.current()).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Download draft copy (.txt)' }))
  expect(await blobs[1]!.text()).toBe(raw)
  expect(h.call).toHaveBeenCalledTimes(1)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('duplicate lines copies the exact touched block, restores backward selection and downloads preserved raw text', async () => {
  const h = setup()
  const user = userEvent.setup()
  const raw = 'one\r\n  two\r\tthree\nlast'
  const blobs: Blob[] = []
  const { create } = stubDraftUrls()
  create.mockImplementation((blob) => {
    blobs.push(blob as Blob)
    return 'blob:duplicated-lines'
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await user.upload(choose(), file('duplicate.txt', raw))
  await screen.findByTestId('local-file-name')
  const input = draft()
  act(() => {
    input.focus()
    input.setSelectionRange(1, 17, 'backward')
    fireEvent.select(input)
  })
  await user.click(screen.getByRole('button', { name: 'Duplicate lines' }))
  expect(draft()).toBe(input)
  expect(input.value).toBe('one\n  two\n\tthree\none\n  two\n\tthree\nlast')
  expect(document.activeElement).toBe(input)
  expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([
    18,
    34,
    'backward',
  ])
  expect(h.markers.current()).not.toBeNull()
  await user.click(screen.getByRole('button', { name: 'Download draft copy (.txt)' }))
  expect(await blobs[0]!.text()).toBe('one\r\n  two\r\tthree\none\n  two\n\tthree\nlast')
  await user.click(screen.getByRole('button', { name: 'Reset draft' }))
  expect(input.value).toBe('one\n  two\n\tthree\nlast')
  expect(h.markers.current()).toBeNull()
  expect(h.call).toHaveBeenCalledTimes(1)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('duplicate refuses a mixed raw break fusion without dirtying or re-encoding the draft', async () => {
  const h = setup()
  const user = userEvent.setup()
  const raw = 'x\r\rY\nZ'
  const blobs: Blob[] = []
  const { create } = stubDraftUrls()
  create.mockImplementation((blob) => {
    blobs.push(blob as Blob)
    return 'blob:refused-duplicate'
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await user.upload(choose(), file('mixed.txt', raw))
  await screen.findByTestId('local-file-name')
  const input = draft()
  act(() => {
    input.focus()
    input.setSelectionRange(2, 2)
    fireEvent.select(input)
  })
  await user.click(screen.getByRole('button', { name: 'Duplicate lines' }))
  expect(input.value).toBe('x\n\nY\nZ')
  expect(
    screen.getByText('This edit would combine distinct line breaks. Nothing changed.'),
  ).toBeTruthy()
  expect(h.markers.current()).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Download draft copy (.txt)' }))
  expect(await blobs[0]!.text()).toBe(raw)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('a duplicate gesture cannot cross visibility ABA in a native selection accessor', async () => {
  const h = setup()
  const user = userEvent.setup()
  await user.upload(choose(), file('duplicate-aba.txt', 'one\r\ntwo'))
  await screen.findByTestId('local-file-name')
  const input = draft()
  act(() => {
    input.focus()
    input.setSelectionRange(0, 0)
    fireEvent.select(input)
  })
  const old = screen.getByRole('button', { name: 'Duplicate lines' })
  const own = Object.getOwnPropertyDescriptor(input, 'selectionStart')
  const native =
    own ?? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'selectionStart')!
  let read = false
  Object.defineProperty(input, 'selectionStart', {
    configurable: true,
    enumerable: native.enumerable ?? false,
    get() {
      const offset = native.get!.call(input) as number
      if (!read) {
        read = true
        h.show(false)
        h.show(true)
      }
      return offset
    },
    set: native.set!,
  })
  try {
    fireEvent.click(old)
    expect(read).toBe(true)
    expect(input.value).toBe('one\ntwo')
    expect(h.markers.current()).toBeNull()
  } finally {
    if (own) Object.defineProperty(input, 'selectionStart', own)
    else Reflect.deleteProperty(input, 'selectionStart')
  }
  expect(old.isConnected).toBe(false)
  fireEvent.click(old)
  expect(input.value).toBe('one\ntwo')
  await user.click(screen.getByRole('button', { name: 'Duplicate lines' }))
  expect(input.value).toBe('one\none\ntwo')
  expect([input.selectionStart, input.selectionEnd]).toEqual([4, 4])
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('duplicate shares Find/IME retirement and does not overwrite a newer selection after commit', async () => {
  const h = setup()
  const user = userEvent.setup()
  await user.upload(choose(), file('duplicate-scope.txt', 'ab\ncd'))
  await screen.findByTestId('local-file-name')
  const input = draft()
  input.focus()
  input.setSelectionRange(0, 0, 'none')
  let old = screen.getByRole('button', { name: 'Duplicate lines' })
  act(() => {
    fireEvent.compositionStart(input)
    fireEvent.click(old)
  })
  expect(input.value).toBe('ab\ncd')
  expect(screen.getByRole('button', { name: 'Duplicate lines' })).toHaveProperty('disabled', true)
  fireEvent.compositionEnd(input)
  old = screen.getByRole('button', { name: 'Duplicate lines' })
  act(() => {
    fireEvent.click(screen.getByRole('button', { name: 'Find in draft' }))
    fireEvent.click(old)
  })
  expect(input.value).toBe('ab\ncd')
  expect(screen.getByRole('button', { name: 'Duplicate lines' })).toHaveProperty('disabled', true)
  await user.keyboard('{Escape}')
  input.focus()
  input.setSelectionRange(0, 0, 'none')
  const setter = vi.spyOn(input, 'setSelectionRange')
  act(() => {
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate lines' }))
    input.setSelectionRange(4, 5, 'forward')
    fireEvent.select(input)
    setter.mockClear()
  })
  expect(input.value).toBe('ab\nab\ncd')
  expect(setter).not.toHaveBeenCalledWith(3, 3, 'none')
  expect(h.markers.current()).not.toBeNull()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('duplicate creates the real dirty hold before a same-batch project switch', async () => {
  const h = setup('en', true)
  const user = userEvent.setup()
  await user.upload(choose(), file('dirty-duplicate.txt', 'one\r\ntwo'))
  await screen.findByTestId('local-file-name')
  const input = draft()
  input.focus()
  input.setSelectionRange(0, 0)
  const duplicate = screen.getByRole('button', { name: 'Duplicate lines' })
  const selector = screen.getByRole('combobox', { name: 'Workbench project' })
  expect(h.markers.current()).toBeNull()
  act(() => {
    duplicate.click()
    expect(h.markers.current()).not.toBeNull()
    fireEvent.change(selector, { target: { value: beta } })
  })
  expect(h.chosen).not.toHaveBeenCalled()
  expect(screen.getByRole('alertdialog')).toBeTruthy()
  await user.click(screen.getByRole('button', { name: 'Stay here' }))
  expect(draft().value).toBe('one\none\ntwo')
  expect(h.dispatch).not.toHaveBeenCalled()
})

test.each([
  ['plain\r\nnext', 'No indentation changed.'],
  ['A\r  \nB', 'This edit would combine distinct line breaks. Nothing changed.'],
] as const)(
  'outdent refusal/no-op leaves exact raw draft unmodified (%#)',
  async (raw, message) => {
    const h = setup()
    const user = userEvent.setup()
    const { create } = stubDraftUrls()
    const blobs: Blob[] = []
    create.mockImplementation((blob) => {
      blobs.push(blob as Blob)
      return 'blob:unchanged-indent'
    })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await user.upload(choose(), file('unchanged.txt', raw))
    await screen.findByTestId('local-file-name')
    const input = draft()
    const offset = raw.startsWith('A') ? 2 : 0
    act(() => {
      input.focus()
      input.setSelectionRange(offset, offset)
      fireEvent.select(input)
    })
    await user.click(screen.getByRole('button', { name: 'Outdent lines' }))
    expect(screen.getByText(message)).toBeTruthy()
    expect(h.markers.current()).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Download draft copy (.txt)' }))
    expect(await blobs[0]!.text()).toBe(raw)
    expect(h.call).toHaveBeenCalledTimes(1)
    expect(h.dispatch).not.toHaveBeenCalled()
  },
)

test('retired indent control cannot act through a same-turn panel visibility ABA', async () => {
  const h = setup(),
    user = userEvent.setup()
  await user.upload(choose(), file('same.txt', 'one\r\ntwo'))
  await screen.findByTestId('local-file-name')
  const input = draft()
  act(() => {
    input.focus()
    input.setSelectionRange(0, 0)
    fireEvent.select(input)
  })
  const stale = screen.getByRole('button', { name: 'Indent lines' })
  act(() => {
    h.show(false)
    h.show(true)
    fireEvent.click(stale)
  })
  expect(input.value).toBe('one\ntwo')
  expect(h.markers.current()).toBeNull()
  expect(draft()).toBe(input)
  expect(stale.isConnected).toBe(false)
  fireEvent.click(stale)
  expect(input.value).toBe('one\ntwo')
  await user.click(screen.getByRole('button', { name: 'Indent lines' }))
  expect(input.value).toBe('  one\ntwo')
  expect([input.selectionStart, input.selectionEnd]).toEqual([2, 2])
  expect(h.markers.current()).not.toBeNull()
})

test('opening Find immediately retires the old indent control before React commits', async () => {
  const h = setup()
  const user = userEvent.setup()
  await user.upload(choose(), file('find-indent.txt', 'one\r\ntwo'))
  await screen.findByTestId('local-file-name')
  const input = draft()
  input.focus()
  input.setSelectionRange(0, 0)
  const stale = screen.getByRole('button', { name: 'Indent lines' })
  const find = screen.getByRole('button', { name: 'Find in draft' })
  act(() => {
    fireEvent.click(find)
    fireEvent.click(stale)
  })
  expect(input.value).toBe('one\ntwo')
  expect(h.markers.current()).toBeNull()
  expect(stale.isConnected).toBe(false)
  expect(screen.getByRole('button', { name: 'Indent lines' })).toHaveProperty('disabled', true)
  fireEvent.click(stale)
  expect(input.value).toBe('one\ntwo')
  await user.keyboard('{Escape}')
  await user.click(screen.getByRole('button', { name: 'Indent lines' }))
  expect(input.value).toBe('  one\ntwo')
})

test('a newer selection before the indent commit supersedes the queued native restoration', async () => {
  const h = setup()
  const user = userEvent.setup()
  await user.upload(choose(), file('selection.txt', 'ab\ncd'))
  await screen.findByTestId('local-file-name')
  const input = draft()
  input.focus()
  input.setSelectionRange(0, 0, 'none')
  const indent = screen.getByRole('button', { name: 'Indent lines' })
  const setter = vi.spyOn(input, 'setSelectionRange')
  act(() => {
    fireEvent.click(indent)
    input.setSelectionRange(4, 5, 'forward')
    fireEvent.select(input)
    setter.mockClear()
  })
  expect(input.value).toBe('  ab\ncd')
  expect(setter).not.toHaveBeenCalledWith(2, 2, 'none')
  expect([input.selectionStart, input.selectionEnd]).not.toEqual([2, 2])
  expect(h.markers.current()).not.toBeNull()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('Find cannot invoke a native range method after its query is retired by the method accessor', async () => {
  const h = setup()
  const user = userEvent.setup()
  await user.upload(choose(), file('find-native.txt', 'foo other'))
  await screen.findByTestId('local-file-name')
  const input = draft()
  act(() => {
    input.focus()
    input.setSelectionRange(0, 0)
  })
  const rangeDescriptor = Object.getOwnPropertyDescriptor(input, 'setSelectionRange')
  await openFind('foo', 'bar')
  const native = input.setSelectionRange
  const calls = vi.fn((start: number, end: number) => native.call(input, start, end))
  let obtained = false
  Object.defineProperty(input, 'setSelectionRange', {
    configurable: true,
    get() {
      obtained = true
      fireEvent.change(search(), { target: { value: 'other' } })
      return calls
    },
  })
  try {
    fireEvent.click(nextMatch())
    expect(obtained).toBe(true)
    expect(calls).not.toHaveBeenCalled()
    expect(selectedRange()).toEqual([0, 0])
  } finally {
    if (rangeDescriptor) Object.defineProperty(input, 'setSelectionRange', rangeDescriptor)
    else Reflect.deleteProperty(input, 'setSelectionRange')
  }
  expect(search().value).toBe('other')
  await user.click(nextMatch())
  expect(selectedRange()).toEqual([4, 9])
  expect(h.markers.current()).toBeNull()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('Find replacement cannot edit the previous match when a native focus accessor changes the selected range', async () => {
  const h = setup()
  const user = userEvent.setup()
  await user.upload(choose(), file('find-focus.txt', 'foo foo'))
  await screen.findByTestId('local-file-name')
  const input = draft()
  input.setSelectionRange(0, 0)
  await openFind('foo', 'bar')
  await user.click(nextMatch())
  expect(selectedRange()).toEqual([0, 3])
  const focus = vi.fn(input.focus.bind(input))
  let obtained = false
  Object.defineProperty(input, 'focus', {
    configurable: true,
    get() {
      obtained = true
      input.setSelectionRange(4, 7)
      return focus
    },
  })
  try {
    fireEvent.click(replaceMatch())
    expect(obtained).toBe(true)
    expect(focus).not.toHaveBeenCalled()
    expect(input.value).toBe('foo foo')
    expect(selectedRange()).toEqual([4, 7])
    expect(h.markers.current()).toBeNull()
    expect(screen.queryByText('Replaced one match in this draft.')).toBeNull()
  } finally {
    Reflect.deleteProperty(input, 'focus')
  }
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('an open draft hit cannot invoke a stale native range method after query change', async () => {
  const h = setup()
  const user = userEvent.setup()
  await user.upload(choose(), file('same.txt', 'alpha foo'))
  await screen.findByTestId('local-file-name')
  const input = draft()
  act(() => {
    input.focus()
    input.setSelectionRange(0, 0)
  })
  const rangeDescriptor = Object.getOwnPropertyDescriptor(input, 'setSelectionRange')
  await searchDrafts('foo')
  const native = input.setSelectionRange
  const calls = vi.fn((start: number, end: number) => native.call(input, start, end))
  let obtained = false
  Object.defineProperty(input, 'setSelectionRange', {
    configurable: true,
    get() {
      obtained = true
      fireEvent.change(draftSearchInput(), { target: { value: 'alpha' } })
      return calls
    },
  })
  try {
    fireEvent.click(openSearchHit(1, 1, 7))
    expect(obtained).toBe(true)
    expect(calls).not.toHaveBeenCalled()
    expect(selectedRange()).toEqual([0, 0])
  } finally {
    if (rangeDescriptor) Object.defineProperty(input, 'setSelectionRange', rangeDescriptor)
    else Reflect.deleteProperty(input, 'setSelectionRange')
  }
  await user.click(openSearchHit(1, 1, 1))
  expect(selectedRange()).toEqual([0, 5])
  expect(input.value).toBe('alpha foo')
  expect(h.markers.current()).toBeNull()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test.each([false, true])(
  'Find range accessor retires exact scope (restored=%s)',
  async (restore) => {
    const h = setup(),
      user = userEvent.setup()
    await user.upload(choose(), file('same.txt', 'alpha foo'))
    await screen.findByTestId('local-file-name')
    const input = draft()
    act(() => {
      input.focus()
      input.setSelectionRange(0, 0)
    })
    const rangeDescriptor = Object.getOwnPropertyDescriptor(input, 'setSelectionRange')
    await openFind('foo', 'bar')
    const stale = nextMatch(),
      call = vi.fn(input.setSelectionRange.bind(input))
    let obtained = false
    Object.defineProperty(input, 'setSelectionRange', {
      configurable: true,
      get() {
        obtained = true
        h.show(false)
        if (restore) h.show(true)
        return call
      },
    })
    try {
      fireEvent.click(stale)
      expect(obtained).toBe(true)
      expect(call).not.toHaveBeenCalled()
      expect(selectedRange()).toEqual([0, 0])
    } finally {
      if (rangeDescriptor) Object.defineProperty(input, 'setSelectionRange', rangeDescriptor)
      else Reflect.deleteProperty(input, 'setSelectionRange')
    }
    expect(stale.isConnected).toBe(false)
    if (!restore) act(() => h.show(true))
    stale.click()
    expect(screen.queryByRole('textbox', { name: 'Find literal text' })).toBeNull()
    await openFind('foo', 'bar')
    await user.click(nextMatch())
    expect(selectedRange()).toEqual([6, 9])
    expect(h.markers.current()).toBeNull()
    expect(h.dispatch).not.toHaveBeenCalled()
  },
)

test.each(['find', 'search'] as const)(
  'retired %s close native focus does not refocus editor',
  async (mode) => {
    const h = setup(),
      user = userEvent.setup()
    await user.upload(choose(), file('same.txt', 'alpha foo'))
    await screen.findByTestId('local-file-name')
    const input = draft()
    if (mode === 'find') await openFind('foo', 'bar')
    else await searchDrafts('foo')
    const close = screen.getByRole('button', {
      name: mode === 'find' ? 'Close find' : 'Close draft search',
    })
    const call = vi.fn(input.focus.bind(input))
    let obtained = false
    Object.defineProperty(input, 'focus', {
      configurable: true,
      get() {
        obtained = true
        h.show(false)
        h.show(true)
        return call
      },
    })
    try {
      fireEvent.click(close)
      expect(obtained).toBe(true)
      expect(call).not.toHaveBeenCalled()
    } finally {
      Reflect.deleteProperty(input, 'focus')
    }
    expect(close.isConnected).toBe(false)
    expect(document.activeElement).not.toBe(input)
    expect(h.markers.current()).toBeNull()
    expect(h.dispatch).not.toHaveBeenCalled()
  },
)

test('open draft range accessor cannot use a hidden and restored panel', async () => {
  const h = setup(),
    user = userEvent.setup()
  await user.upload(choose(), file('same.txt', 'alpha foo'))
  await screen.findByTestId('local-file-name')
  const input = draft()
  act(() => {
    input.focus()
    input.setSelectionRange(0, 0)
  })
  const rangeDescriptor = Object.getOwnPropertyDescriptor(input, 'setSelectionRange')
  await searchDrafts('foo')
  const stale = openSearchHit(1, 1, 7)
  const call = vi.fn(input.setSelectionRange.bind(input))
  let obtained = false
  Object.defineProperty(input, 'setSelectionRange', {
    configurable: true,
    get() {
      obtained = true
      h.show(false)
      h.show(true)
      return call
    },
  })
  try {
    fireEvent.click(stale)
    expect(obtained).toBe(true)
    expect(call).not.toHaveBeenCalled()
    expect(selectedRange()).toEqual([0, 0])
  } finally {
    if (rangeDescriptor) Object.defineProperty(input, 'setSelectionRange', rangeDescriptor)
    else Reflect.deleteProperty(input, 'setSelectionRange')
  }
  expect(stale.isConnected).toBe(false)
  await searchDrafts('alpha')
  await user.click(openSearchHit(1, 1, 1))
  expect(selectedRange()).toEqual([0, 5])
  expect(h.markers.current()).toBeNull()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('cross-draft query value accessor cannot switch after its scope was retired', async () => {
  const h = setup(),
    user = userEvent.setup()
  await user.upload(choose(), [file('same.txt', 'alpha foo'), file('same.txt', 'beta foo')])
  const switcher = (await screen.findByRole('combobox', {
    name: 'Open files',
  })) as HTMLSelectElement
  await searchDrafts('foo')
  const query = draftSearchInput() as HTMLInputElement
  const stale = openSearchHit(2, 1, 6)
  const own = Object.getOwnPropertyDescriptor(query, 'value')
  const original = own ?? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!
  let obtained = false
  Object.defineProperty(query, 'value', {
    configurable: true,
    enumerable: original.enumerable ?? false,
    get() {
      const raw = original.get!.call(query) as string
      if (!obtained) {
        obtained = true
        h.show(false)
        h.show(true)
      }
      return raw
    },
    set: original.set!,
  })
  try {
    fireEvent.click(stale)
    expect(obtained).toBe(true)
    expect(draft().value).toBe('alpha foo')
    expect(switcher.value).toBe('0')
  } finally {
    if (own) Object.defineProperty(query, 'value', own)
    else Reflect.deleteProperty(query, 'value')
  }
  expect(stale.isConnected).toBe(false)
  await searchDrafts('foo')
  await user.click(openSearchHit(2, 1, 6))
  expect(draft().value).toBe('beta foo')
  expect(selectedRange()).toEqual([5, 8])
  expect(h.markers.current()).toBeNull()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('returning to the same Find query during native selection does not re-arm the old intent', async () => {
  const h = setup(),
    user = userEvent.setup()
  await user.upload(choose(), file('same.txt', 'foo other'))
  await screen.findByTestId('local-file-name')
  const input = draft()
  input.setSelectionRange(0, 0)
  await openFind('foo', 'bar')
  const native = input.setSelectionRange
  const call = vi.fn((start: number, end: number) => {
    native.call(input, start, end)
    flushSync(() => fireEvent.change(search(), { target: { value: 'other' } }))
    flushSync(() => fireEvent.change(search(), { target: { value: 'foo' } }))
  })
  Object.defineProperty(input, 'setSelectionRange', { value: call, configurable: true })
  try {
    fireEvent.click(nextMatch())
    expect(call).toHaveBeenCalledTimes(1)
    expect(search().value).toBe('foo')
    expect(selectedRange()).toEqual([0, 3])
    expect(replaceMatch().disabled).toBe(true)
    expect(h.markers.current()).toBeNull()
  } finally {
    Reflect.deleteProperty(input, 'setSelectionRange')
  }
  await user.click(nextMatch())
  expect(replaceMatch().disabled).toBe(false)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('wrap changes layout of the same native draft without editing or moving its selection', async () => {
  const h = setup(),
    user = userEvent.setup()
  const tail = 'x'.repeat(240) + ' 😀\rlast',
    raw = 'first\r\n' + tail
  const { create } = stubDraftUrls(),
    blobs: Blob[] = []
  create.mockImplementation((blob) => {
    blobs.push(blob as Blob)
    return 'blob:fixture'
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await user.upload(choose(), file('long.txt', raw))
  await screen.findByTestId('local-file-name')
  const input = draft(),
    checkbox = () => screen.getByRole('checkbox', { name: 'Wrap long lines' }) as HTMLInputElement
  expect(checkbox().checked).toBe(true)
  expect(input.wrap).toBe('soft')
  act(() => {
    input.focus()
    input.setSelectionRange(0, 5, 'backward')
    fireEvent.select(input)
  })
  await user.click(checkbox())
  expect(checkbox().checked).toBe(false)
  expect(draft()).toBe(input)
  expect(input.wrap).toBe('off')
  expect(input.classList.contains('whitespace-pre')).toBe(true)
  expect(selectedRange()).toEqual([0, 5])
  expect(input.selectionDirection).toBe('backward')
  expect(input.value).toBe(raw.replace(/\r\n?|\n/g, '\n'))
  expect(h.markers.current()).toBeNull()
  const expected = 'edited\r\n' + tail
  fireEvent.change(input, { target: { value: expected.replace(/\r\n?|\n/g, '\n') } })
  const dirty = h.markers.current()
  expect(dirty).not.toBeNull()
  expect(input.wrap).toBe('off')
  act(() => {
    input.focus()
    input.setSelectionRange(0, 6, 'backward')
    fireEvent.select(input)
  })
  await user.click(checkbox())
  expect(checkbox().checked).toBe(true)
  expect(draft()).toBe(input)
  expect(input.wrap).toBe('soft')
  expect(selectedRange()).toEqual([0, 6])
  expect(input.selectionDirection).toBe('backward')
  expect(h.markers.current()).toBe(dirty)
  await user.click(screen.getByRole('button', { name: 'Download draft copy (.txt)' }))
  expect(await blobs[0]!.text()).toBe(expected)
  expect(h.call).toHaveBeenCalledTimes(1)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('wrap is local to one mounted editor and stale hidden-panel controls cannot set it', async () => {
  const h = setup(),
    user = userEvent.setup()
  await user.upload(choose(), [file('a.txt', 'alpha'), file('b.txt', 'beta')])
  const switcher = await screen.findByRole('combobox', { name: 'Open files' })
  const checkbox = () =>
    screen.getByRole('checkbox', { name: 'Wrap long lines' }) as HTMLInputElement
  await user.click(checkbox())
  const stale = checkbox(),
    input = draft()
  expect(input.wrap).toBe('off')
  act(() => {
    h.show(false)
    h.show(true)
    stale.click()
  })
  expect(stale.isConnected).toBe(false)
  expect(checkbox().checked).toBe(false)
  expect(draft()).toBe(input)
  stale.click()
  expect(checkbox().checked).toBe(false)
  await user.click(checkbox())
  expect(input.wrap).toBe('soft')
  await user.click(checkbox())
  const oldFile = checkbox()
  await user.selectOptions(switcher, '1')
  expect(draft().value).toBe('beta')
  expect(checkbox().checked).toBe(true)
  expect(oldFile.isConnected).toBe(false)
  oldFile.click()
  expect(draft().wrap).toBe('soft')
  await user.selectOptions(switcher, '0')
  expect(draft().value).toBe('alpha')
  expect(checkbox().checked).toBe(true)
  expect(h.markers.current()).toBeNull()
  expect(h.dispatch).not.toHaveBeenCalled()
})
