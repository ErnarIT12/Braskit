import type { ClientSession } from '@braskit/client-core'
import {
  advanceParallelDraftCoding,
  cancelParallelDraftCoding,
  getParallelDraftCodingAvailability,
  getReviewAvailability,
  startParallelDraftCoding,
} from '@braskit/contracts'
import { createI18n } from '@braskit/i18n'
import type { PanelWindowLocation } from '@braskit/workbench'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { DraftMarkersContext } from '../../project-switch/context.ts'
import { createDraftMarkers } from '../../project-switch/drafts.ts'
import { AppProviders, WorkbenchProjectContext } from '../../providers.tsx'
import { createReviewHandoff, projectChoice } from '../../review-handoff/model.ts'
import { ReviewHandoffContext } from '../../review-handoff/scope.ts'
import { fakeProjectsSession, project } from '../projects/fake-session.ts'
import { localFilePanel } from './LocalFilePanel.tsx'
import { reserveCodingRunId, writableCodingConnection } from './draft-coding-common.ts'

const alpha = '00000000-0000-4000-8000-000000000001'
const beta = '00000000-0000-4000-8000-000000000002'
const raw = 'prefix\r\nselected\nuntouched\r'
const normal = 'prefix\nselected\nuntouched\n'
const answer = { a: 'updated <a>', b: 'updated <b>' }
const usage = { kind: 'reported', inputTokens: 11, outputTokens: 2 } as const
type Slot = 'a' | 'b'
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const panel = () => screen.getByRole('region', { name: 'Compare two coding proposals' })
const worker = (slot: Slot) =>
  within(panel()).getByRole('region', { name: slot === 'a' ? /^Worker A$/ : /^Worker B$/ })
const open = () => screen.getByRole('button', { name: /^Compare two coding proposals$/ })
const draft = () => screen.getByRole('textbox', { name: /^Local draft$/ }) as HTMLTextAreaElement
const start = () => within(panel()).getByRole('button', { name: /^Start both workers$/ })
const advance = (slot: Slot) =>
  within(worker(slot)).queryByRole('button', {
    name: new RegExp('^Continue Worker ' + slot.toUpperCase() + '$'),
  })
const cancel = (slot: Slot) =>
  within(worker(slot)).queryByRole('button', {
    name: new RegExp('^Cancel Worker ' + slot.toUpperCase() + '$'),
  })
const choose = (slot: Slot) =>
  within(worker(slot)).queryByRole('button', {
    name: new RegExp('^Choose Worker ' + slot.toUpperCase() + ' proposal$'),
  })
const apply = () =>
  within(panel()).queryByRole('button', { name: /^Apply chosen proposal to local draft$/ })
const instruction = (slot: Slot) =>
  within(worker(slot)).getByRole('textbox', {
    name: new RegExp('^Worker ' + slot.toUpperCase() + ' coding instruction$'),
  })
const consent = (slot: Slot) =>
  within(worker(slot)).getByRole('checkbox', {
    name: new RegExp(
      '^I approve both Worker ' + slot.toUpperCase() + ' API requests and this exact selection\\.$',
    ),
  })

function setup(
  options: {
    start?: (groupId: string) => Promise<unknown>
    proposal?: (groupId: string, slot: Slot) => Promise<unknown>
  } = {},
) {
  const fixture = fakeProjectsSession([project(alpha, 'Alpha'), project(beta, 'Beta')])
  const marks: Array<{ name: string; params: unknown }> = []
  const call = vi.fn(async (method: { name: string }, params: unknown) => {
    if (method.name === getReviewAvailability.name) return { configured: false }
    marks.push({ name: method.name, params })
    if (method.name === getParallelDraftCodingAvailability.name) return { configured: true }
    const { groupId, slot } = params as { groupId: string; slot: Slot }
    if (method.name === startParallelDraftCoding.name)
      return options.start
        ? options.start(groupId)
        : {
            groupId,
            workers: [
              { kind: 'read_requested', usage },
              { kind: 'read_requested', usage },
            ],
          }
    if (method.name === advanceParallelDraftCoding.name)
      return options.proposal
        ? options.proposal(groupId, slot)
        : {
            groupId,
            slot,
            oldText: 'selected',
            newText: answer[slot],
            usage,
          }
    if (method.name === cancelParallelDraftCoding.name) return { cancelled: true }
    throw Error('Unexpected fixture RPC')
  })
  const client = { ...fixture.session, rpc: { call } } as unknown as ClientSession
  const broker = createReviewHandoff(alpha, client)
  const markers = createDraftMarkers()
  const location: PanelWindowLocation = { isPoppedOut: () => false, onChange: () => () => {} }
  const i18n = createI18n('en')
  const Panel = localFilePanel.component
  function tree(projectId: string) {
    return (
      <AppProviders session={client} i18n={i18n}>
        <WorkbenchProjectContext value={projectId}>
          <DraftMarkersContext value={markers}>
            <ReviewHandoffContext value={broker}>
              <Panel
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
  async function prepare() {
    await user.upload(
      screen.getByLabelText('Choose local text files'),
      new File([raw], 'fixture.txt'),
    )
    await screen.findByTestId('local-file-name')
    const element = draft()
    element.focus()
    element.setSelectionRange(7, 15)
    fireEvent.select(element)
    await user.click(open())
    await waitFor(() => expect(start()).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Draft Coding (API)' })).toBeNull()
    await user.type(instruction('a'), 'Refactor')
    await user.type(instruction('b'), 'Simplify')
    await user.click(consent('a'))
    expect(start()).toHaveProperty('disabled', true)
    await user.click(consent('b'))
    expect(start()).toHaveProperty('disabled', false)
  }
  return { ...fixture, ...view, user, prepare, marks, broker, client, markers, tree }
}
const names = (h: ReturnType<typeof setup>) => h.marks.map((m) => m.name)

test('explicit two tasks, overlapping Continue gestures and one chosen preview/Apply/Undo', async () => {
  const a = Promise.withResolvers<unknown>()
  const b = Promise.withResolvers<unknown>()
  const h = setup({ proposal: (_, slot) => (slot === 'a' ? a.promise : b.promise) })
  await h.prepare()
  expect(names(h)).toEqual([getParallelDraftCodingAvailability.name])
  await h.user.click(start())
  await waitFor(() => expect(advance('a')).toBeTruthy())
  expect(h.marks[1]!.params).toMatchObject({
    projectId: alpha,
    groupId: expect.any(String),
    sequence: 1,
    approvedText: 'selected',
    tasks: [
      { instruction: 'Refactor', acknowledged: true },
      { instruction: 'Simplify', acknowledged: true },
    ],
  })
  const { groupId } = h.marks[1]!.params as { groupId: string }
  const ca = advance('a')!
  const cb = advance('b')!
  act(() => {
    ca.click()
    cb.click()
  })
  expect(h.marks.slice(2)).toEqual([
    { name: advanceParallelDraftCoding.name, params: { groupId, slot: 'a' } },
    { name: advanceParallelDraftCoding.name, params: { groupId, slot: 'b' } },
  ])
  await act(async () =>
    b.resolve({ groupId, slot: 'b', oldText: 'selected', newText: answer.b, usage }),
  )
  expect(choose('b')).toHaveProperty('disabled', true)
  expect(draft().value).toBe(normal)
  await act(async () =>
    a.resolve({ groupId, slot: 'a', oldText: 'selected', newText: answer.a, usage }),
  )
  expect(choose('a')).toHaveProperty('disabled', false)
  expect(choose('b')).toHaveProperty('disabled', false)
  const oldA = choose('a')!
  const oldB = choose('b')!
  act(() => {
    oldB.click()
    oldA.click()
  })
  expect(screen.getByText('Worker B proposal chosen; review it before applying.')).toBeTruthy()
  expect(draft().value).toBe(normal)
  expect(h.markers.current()).toBeNull()
  await h.user.click(apply()!)
  expect(draft().value).toBe('prefix\nupdated <b>\nuntouched\n')
  expect(h.markers.current()).not.toBeNull()
  expect(screen.queryByRole('region', { name: 'Compare two coding proposals' })).toBeNull()
  expect(h.container.querySelector('b')).toBeNull()
  await h.user.click(screen.getByRole('button', { name: 'Undo proposed replacement' }))
  expect(draft().value).toBe(normal)
  expect(h.markers.current()).toBeNull()
  expect(names(h)).toEqual([
    getParallelDraftCodingAvailability.name,
    startParallelDraftCoding.name,
    advanceParallelDraftCoding.name,
    advanceParallelDraftCoding.name,
  ])
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('a worker canceled while group start is pending cannot be resurrected by the tuple; sibling can continue', async () => {
  const pending = Promise.withResolvers<unknown>()
  const h = setup({ start: () => pending.promise })
  await h.prepare()
  await h.user.click(start())
  const { groupId } = h.marks[1]!.params as { groupId: string }
  await h.user.click(cancel('a')!)
  expect(h.marks[2]).toEqual({
    name: cancelParallelDraftCoding.name,
    params: { groupId, slot: 'a' },
  })
  await act(async () =>
    pending.resolve({
      groupId,
      workers: [
        { kind: 'read_requested', usage },
        { kind: 'read_requested', usage },
      ],
    }),
  )
  expect(advance('a')).toBeNull()
  expect(advance('b')).toBeTruthy()
  await h.user.click(advance('b')!)
  await waitFor(() => expect(choose('b')).toBeTruthy())
  expect(choose('b')).toHaveProperty('disabled', false)
  expect(draft().value).toBe(normal)
})

test('scope retirement blocks both stale replies; no extra advances or local edit', async () => {
  const a = Promise.withResolvers<unknown>()
  const b = Promise.withResolvers<unknown>()
  const h = setup({ proposal: (_, slot) => (slot === 'a' ? a.promise : b.promise) })
  await h.prepare()
  await h.user.click(start())
  await waitFor(() => expect(advance('a')).toBeTruthy())
  const { groupId } = h.marks[1]!.params as { groupId: string }
  await h.user.click(advance('a')!)
  await h.user.click(advance('b')!)
  act(() => projectChoice(h.broker, () => {})(beta))
  expect(h.marks.filter((m) => m.name === cancelParallelDraftCoding.name)).toEqual([
    { name: cancelParallelDraftCoding.name, params: { groupId, slot: 'all' } },
  ])
  await act(async () => {
    a.resolve({ groupId, slot: 'a', oldText: 'selected', newText: answer.a, usage })
    b.resolve({ groupId, slot: 'b', oldText: 'selected', newText: answer.b, usage })
  })
  expect(screen.queryByRole('region', { name: 'Compare two coding proposals' })).toBeNull()
  expect(draft().value).toBe(normal)
  expect(h.markers.current()).toBeNull()
})

test('a group ID reserved on another coding surface cannot start or cancel from Local file', async () => {
  const h = setup()
  await h.prepare()
  const connection = h.connection.getState()
  if (!writableCodingConnection(connection)) throw Error('Expected writable fixture')
  const id = '81b33cb2-1099-46f8-8123-c01d43c48cfe'
  expect(reserveCodingRunId(connection, id)).toBe(true)
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(id)
  await h.user.click(start())
  expect(names(h)).toEqual([getParallelDraftCodingAvailability.name])
})
