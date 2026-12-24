import type { ClientSession } from '@braskit/client-core'
import {
  advanceDraftCoding,
  cancelDraftCoding,
  getDraftCodingAvailability,
  getReviewAvailability,
  startDraftCoding,
} from '@braskit/contracts'
import { createI18n } from '@braskit/i18n'
import type { PanelWindowLocation } from '@braskit/workbench'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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
const raw = 'prefix\r\nselected\nuntouched\r'
const normalized = 'prefix\nselected\nuntouched\n'
const changed = 'prefix\r\nupdated <b>\nuntouched\r'
const displayedChanged = 'prefix\nupdated <b>\nuntouched\n'
const task = 'Replace selected text safely.'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const draft = () => screen.getByRole('textbox', { name: 'Local draft' }) as HTMLTextAreaElement
const openCoding = () => screen.getByRole('button', { name: 'Draft Coding (API)' })
const run = () => screen.getByRole('button', { name: 'Run task' })
const advance = () => screen.queryByRole('button', { name: 'Continue to proposal' })
const apply = () => screen.queryByRole('button', { name: 'Apply coding proposal to local draft' })
const consent = () =>
  screen.getByRole('checkbox', { name: 'I approve both API requests and this exact selection.' })
const choose = () => screen.getByLabelText('Choose local text files')
const cancel = () => screen.getByRole('button', { name: 'Cancel coding run' })
const instruction = () => screen.getByRole('textbox', { name: 'Coding instruction' })

function setup(
  options: {
    configured?: boolean
    start?: (runId: string) => Promise<unknown>
    proposal?: (runId: string) => Promise<unknown>
  } = {},
) {
  const fixture = fakeProjectsSession([project(alpha, 'Alpha'), project(beta, 'Beta')])
  const marks: Array<{ name: string; params: unknown }> = []
  const call = vi.fn(async (method: { name: string }, params: unknown) => {
    if (method.name === getReviewAvailability.name) return { configured: false }
    marks.push({ name: method.name, params })
    if (method.name === getDraftCodingAvailability.name)
      return { configured: options.configured ?? true }
    const { runId } = params as { runId: string }
    if (method.name === startDraftCoding.name)
      return options.start ? options.start(runId) : { kind: 'read_requested', runId }
    if (method.name === advanceDraftCoding.name)
      return options.proposal
        ? options.proposal(runId)
        : {
            kind: 'proposal',
            runId,
            oldText: 'selected',
            newText: 'updated <b>',
          }
    if (method.name === cancelDraftCoding.name) return { cancelled: true }
    throw Error('Unexpected test RPC')
  })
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
  function move(next: boolean) {
    outside = next
    for (const listener of listeners) listener(next)
  }
  const Panel = localFilePanel.component
  function tree(project: string, mount = 0) {
    return (
      <AppProviders i18n={i18n} session={client}>
        <WorkbenchProjectContext value={project}>
          <DraftMarkersContext value={markers}>
            <ReviewHandoffContext value={broker}>
              <Panel
                key={mount}
                params={{}}
                panelId="local-file"
                api={{ setTitle() {}, close() {}, updateParams() {}, windowLocation: location }}
              />
            </ReviewHandoffContext>
          </DraftMarkersContext>
        </WorkbenchProjectContext>
      </AppProviders>
    )
  }
  const view = render(tree(alpha))
  const user = userEvent.setup()
  async function open() {
    await user.upload(choose(), new File([raw], 'fixture.txt'))
    await screen.findByTestId('local-file-name')
    const element = draft()
    element.focus()
    element.setSelectionRange(7, 15)
    fireEvent.select(element)
    await user.click(openCoding())
  }
  async function ready() {
    await open()
    await screen.findByRole('button', { name: 'Run task' })
    await user.type(instruction(), task)
    await user.click(consent())
  }
  return {
    ...fixture,
    ...view,
    client,
    broker,
    markers,
    call,
    marks,
    user,
    open,
    ready,
    move,
    tree,
  }
}
const names = (h: ReturnType<typeof setup>) => h.marks.map((m) => m.name)

test('explicitly approves two requests, then applies an isolated literal proposal and exact Undo locally', async () => {
  const h = setup()
  const { create } = stubDraftUrls()
  const blobs: Blob[] = []
  create.mockImplementation((blob) => {
    blobs.push(blob as Blob)
    return 'blob:fixture'
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  expect(h.marks).toEqual([])
  await h.open()
  await screen.findByRole('button', { name: 'Run task' })
  expect(screen.getByRole('region', { name: 'Exact approved draft selection' }).textContent).toBe(
    'selected',
  )
  expect(names(h)).toEqual([getDraftCodingAvailability.name])
  expect(run()).toHaveProperty('disabled', true)
  await h.user.type(instruction(), task)
  expect(run()).toHaveProperty('disabled', true)
  await h.user.click(consent())
  // The separate ordinary Review broker must never see the coding selection.
  expect(h.broker.replacement.offer(alpha, h.client, 'manual reply', () => true)).toBeNull()
  await h.user.click(run())
  await waitFor(() => expect(advance()).toBeTruthy())
  expect(names(h)).toEqual([getDraftCodingAvailability.name, startDraftCoding.name])
  const start = h.marks[1]!.params as { runId: string }
  expect(start).toEqual({
    projectId: alpha,
    runId: expect.any(String),
    sequence: 1,
    acknowledged: true,
    instruction: task,
    approvedText: 'selected',
  })
  expect(draft().value).toBe(normalized)
  await h.user.click(advance()!)
  await waitFor(() => expect(apply()).toBeTruthy())
  expect(h.marks[2]).toEqual({ name: advanceDraftCoding.name, params: { runId: start.runId } })
  expect(screen.getByRole('region', { name: 'Selected draft text' }).textContent).toBe('selected')
  expect(screen.getByRole('region', { name: 'Proposed replacement text' }).textContent).toBe(
    'updated <b>',
  )
  expect(h.markers.current()).toBeNull()
  expect(draft().value).toBe(normalized)
  act(() => {
    apply()!.click()
    expect(h.markers.current()).not.toBeNull()
  })
  expect(draft().value).toBe(displayedChanged)
  expect(h.container.querySelector('b')).toBeNull()
  expect(apply()).toBeNull()
  expect(names(h)).toEqual([
    getDraftCodingAvailability.name,
    startDraftCoding.name,
    advanceDraftCoding.name,
  ])
  await h.user.click(screen.getByRole('button', { name: 'Download draft copy (.txt)' }))
  expect(await blobs[0]!.text()).toBe(changed)
  await h.user.click(screen.getByRole('button', { name: 'Undo proposed replacement' }))
  expect(draft().value).toBe(normalized)
  expect(h.markers.current()).toBeNull()
  await h.user.click(screen.getByRole('button', { name: 'Download draft copy (.txt)' }))
  expect(await blobs[1]!.text()).toBe(raw)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('unconfigured provider never receives a task; editing an instruction revokes previous consent', async () => {
  const unavailable = setup({ configured: false })
  await unavailable.open()
  await screen.findByText('Draft Coding is not configured on this server.')
  expect(names(unavailable)).toEqual([getDraftCodingAvailability.name])
  expect(screen.queryByRole('button', { name: 'Run task' })).toBeNull()
  unavailable.unmount()
  const h = setup()
  await h.ready()
  expect(run()).toHaveProperty('disabled', false)
  fireEvent.change(instruction(), { target: { value: 'Different instruction' } })
  expect(consent()).toHaveProperty('checked', false)
  expect(run()).toHaveProperty('disabled', true)
  expect(names(h)).toEqual([getDraftCodingAvailability.name])
})

test('late stage one after local edit is ignored and canceled once on the same link', async () => {
  let finish: ((value: unknown) => void) | undefined
  const h = setup({
    start: () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  })
  await h.ready()
  await h.user.click(run())
  const { runId } = h.marks[1]!.params as { runId: string }
  fireEvent.change(draft(), { target: { value: 'later draft' } })
  expect(h.marks[2]).toEqual({ name: cancelDraftCoding.name, params: { runId } })
  await act(async () => finish?.({ kind: 'read_requested', runId }))
  expect(advance()).toBeNull()
  expect(apply()).toBeNull()
  expect(draft().value).toBe('later draft')
  expect(names(h)).toEqual([
    getDraftCodingAvailability.name,
    startDraftCoding.name,
    cancelDraftCoding.name,
  ])
})

test.each([
  'selection',
  'reconnect',
  'project',
  'registration',
  'dock',
  'picker',
  'cancel',
] as const)('an awaiting run cannot advance following %s invalidation', async (event) => {
  const h = setup()
  await h.ready()
  await h.user.click(run())
  await waitFor(() => expect(advance()).toBeTruthy())
  const stale = advance()!
  const connection = h.connection.getState()
  act(() => {
    if (event === 'selection') {
      const input = draft()
      input.focus()
      input.setSelectionRange(0, 1)
      fireEvent.select(input)
      input.setSelectionRange(7, 15)
      fireEvent.select(input)
    } else if (event === 'reconnect') {
      h.connection.setState({ status: 'connecting', attempt: 1 }, true)
      h.connection.setState(connection, true)
    } else if (event === 'project') {
      projectChoice(h.broker, (id) => h.rerender(h.tree(id)))(beta)
      expect(h.broker.matches(alpha, h.client)).toBe(false)
    } else if (event === 'registration') {
      h.confirm({ remove: [alpha] })
      h.confirm({ upsert: [project(alpha, 'Alpha')] })
    } else if (event === 'dock') {
      h.move(true)
      h.move(false)
    } else if (event === 'picker') fireEvent.click(choose())
    else cancel().click()
    stale.click()
  })
  expect(advance()).toBeNull()
  expect(apply()).toBeNull()
  expect(names(h)).not.toContain(advanceDraftCoding.name)
  expect(names(h).filter((name) => name === cancelDraftCoding.name)).toHaveLength(
    event === 'reconnect' ? 0 : 1,
  )
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('a different proposal target is never shown or applied and sequences survive same-link remounts', async () => {
  const h = setup({
    proposal: async (runId) => ({
      kind: 'proposal',
      runId,
      oldText: 'different target',
      newText: 'updated <b>',
    }),
  })
  await h.ready()
  await h.user.click(run())
  await waitFor(() => expect(advance()).toBeTruthy())
  await h.user.click(advance()!)
  await screen.findByText(
    'Coding stopped or could not be verified. A request may already have incurred a charge. Nothing is retried automatically.',
  )
  expect(apply()).toBeNull()
  expect(draft().value).toBe(normalized)
  expect(h.markers.current()).toBeNull()
  const first = h.marks[1]!.params as { sequence: number; runId: string }
  h.rerender(h.tree(alpha, 1))
  await h.ready()
  await h.user.click(run())
  await waitFor(() => expect(advance()).toBeTruthy())
  const starts = h.marks.filter((mark) => mark.name === startDraftCoding.name)
  const second = starts[1]!.params as { sequence: number; runId: string }
  expect(second.sequence).toBe(first.sequence + 1)
  expect(second.runId).not.toBe(first.runId)
  await h.user.click(cancel())
  expect(apply()).toBeNull()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('a late second-stage reply cannot create a proposal after explicit Cancel', async () => {
  let finish: ((value: unknown) => void) | undefined
  const h = setup({
    proposal: () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  })
  await h.ready()
  await h.user.click(run())
  await waitFor(() => expect(advance()).toBeTruthy())
  const { runId } = h.marks[1]!.params as { runId: string }
  await h.user.click(advance()!)
  expect(names(h)).toEqual([
    getDraftCodingAvailability.name,
    startDraftCoding.name,
    advanceDraftCoding.name,
  ])
  await h.user.click(cancel())
  await act(async () =>
    finish?.({ kind: 'proposal', runId, oldText: 'selected', newText: 'updated' }),
  )
  expect(apply()).toBeNull()
  expect(draft().value).toBe(normalized)
  expect(h.markers.current()).toBeNull()
  expect(h.marks[3]).toEqual({ name: cancelDraftCoding.name, params: { runId } })
  expect(h.marks).toHaveLength(4)
})

test('read-only permission or selection beyond the limit prevents even availability RPC', async () => {
  const h = setup()
  const connection = h.connection.getState()
  if (connection.status !== 'open') throw Error('Expected an open fixture')
  act(() =>
    h.connection.setState(
      { ...connection, session: { ...connection.session, scopes: ['read'] } },
      true,
    ),
  )
  await h.open()
  expect(h.marks).toEqual([])
  expect(screen.queryByRole('button', { name: 'Run task' })).toBeNull()
  act(() => h.connection.setState(connection, true))
  await h.user.upload(choose(), new File(['x'.repeat(2001)], 'over-limit.txt'))
  await screen.findByTestId('local-file-name')
  const input = draft()
  input.focus()
  input.setSelectionRange(0, input.value.length)
  fireEvent.select(input)
  await h.user.click(openCoding())
  expect(h.marks).toEqual([])
  expect(screen.queryByRole('button', { name: 'Run task' })).toBeNull()
})

test('a completed preview is revoked by selection change without another provider request', async () => {
  const h = setup()
  await h.ready()
  await h.user.click(run())
  await waitFor(() => expect(advance()).toBeTruthy())
  await h.user.click(advance()!)
  await waitFor(() => expect(apply()).toBeTruthy())
  const stale = apply()!
  act(() => {
    const input = draft()
    input.focus()
    input.setSelectionRange(0, 1)
    fireEvent.select(input)
    input.setSelectionRange(7, 15)
    fireEvent.select(input)
    stale.click()
  })
  expect(apply()).toBeNull()
  expect(draft().value).toBe(normalized)
  expect(h.markers.current()).toBeNull()
  expect(names(h)).toEqual([
    getDraftCodingAvailability.name,
    startDraftCoding.name,
    advanceDraftCoding.name,
  ])
})
