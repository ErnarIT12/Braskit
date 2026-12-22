import type { ClientSession } from '@braskit/client-core'
import { createI18n, resources } from '@braskit/i18n'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { AppProviders, WorkbenchProjectContext } from '../../providers.tsx'
import { fakeProjectsSession } from '../projects/fake-session.ts'
import { localFilePanel } from './LocalFilePanel.tsx'

const alpha = '00000000-0000-4000-8000-000000000001'
const beta = '00000000-0000-4000-8000-000000000002'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function setup(language: 'en' | 'ru' = 'en') {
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
        <Panel
          params={{}}
          panelId="local-file"
          api={{ setTitle() {}, close() {}, updateParams() {}, windowLocation }}
        />
      </WorkbenchProjectContext>
    </AppProviders>
  )
  const view = render(project(alpha))
  return { ...fixture, call, project, move, listeners, ...view }
}

const choose = () => screen.getByLabelText('Choose a local text file')
const draft = () => screen.getByRole('textbox', { name: 'Local draft' }) as HTMLTextAreaElement
const clear = () => screen.getByRole('button', { name: 'Clear file' })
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
  const upload = () =>
    fireEvent.change(choose(), { target: { files: [file('late.txt', 'fixture')] } })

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
  fireEvent.change(choose(), { target: { files: [file('late.txt', 'fixture')] } })
  act(() => h.move(true))
  expect(screen.queryByLabelText('Choose a local text file')).toBeNull()
  expect(screen.getByText('Open Local file in the main workbench window.')).toBeTruthy()
  act(() => h.move(false))
  fireEvent.change(choose(), { target: { files: [file('late.txt', 'fixture')] } })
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
  await user.upload(screen.getByLabelText(strings.choose), file('empty.txt', ''))
  expect((await screen.findByTestId('local-file-name')).textContent).toBe('empty.txt')
  const localizedDraft = screen.getByRole('textbox', { name: strings.draft }) as HTMLTextAreaElement
  expect(localizedDraft.value).toBe('')
  await user.click(screen.getByRole('button', { name: strings.compare }))
  expect(screen.getByText(strings.noChanges)).toBeTruthy()
})
