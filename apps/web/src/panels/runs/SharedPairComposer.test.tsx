import {
  advanceParallelDraftCoding,
  cancelParallelDraftCoding,
  getParallelDraftCodingProjectCapacity,
  projectsTopic,
  startParallelDraftCoding,
  type ParallelDraftCodingStartInput,
} from '@braskit/contracts'
import { resources } from '@braskit/i18n'
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { alpha, beta, setup } from './runs-test-fixture.tsx'
import { project } from '../projects/fake-session.ts'
import { reserveCodingRunId, writableCodingConnection } from '../local-file/draft-coding-common.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
type Method = { name: string }
const usage = { kind: 'reported', inputTokens: 12, outputTokens: 3 }
const waiting = (groupId: string) => ({
  groupId,
  workers: [
    { kind: 'read_requested', usage },
    { kind: 'read_requested', usage },
  ],
})
const openButton = () => screen.getByRole('button', { name: 'Check and open pair composer' })
const prepare = () => screen.getByRole('button', { name: 'Prepare project pair' })
function fixture(
  options: {
    capacity?: unknown
    linked?: boolean
    visible?: boolean
    projectId?: string
    router?: (method: Method, params: unknown) => Promise<unknown>
  } = {},
) {
  const provider = vi.fn(async (method: Method, params: unknown) => {
    if (method.name === getParallelDraftCodingProjectCapacity.name)
      return options.capacity ?? { kind: 'configured', maxGroups: 2 }
    if (options.router) return options.router(method, params)
    if (method.name === startParallelDraftCoding.name)
      return waiting((params as ParallelDraftCodingStartInput).groupId)
    if (method.name === cancelParallelDraftCoding.name) return { cancelled: true }
    throw Error('Unexpected method')
  })
  const h = setup(
    async () => ({ kind: 'none' }),
    options.projectId ?? null,
    options.visible !== false,
    undefined,
    {
      withSwitcher: options.linked !== false,
      composerCall: provider,
    },
  )
  return {
    ...h,
    provider,
    matches: (method: Method) => provider.mock.calls.filter(([m]) => m.name === method.name),
  }
}
type H = ReturnType<typeof fixture>
async function open(h: H) {
  await h.user.click(openButton())
  await screen.findByRole('combobox', { name: 'Registered project' })
}
async function add(h: H, id: string) {
  await h.user.selectOptions(screen.getByRole('combobox', { name: 'Registered project' }), id)
  await h.user.click(prepare())
  return screen.getByRole('region', {
    name: id === alpha ? 'Pair 1: Alpha workspace' : 'Pair 2: Beta workspace',
  })
}
async function fill(h: H, row: HTMLElement, text: string) {
  const r = within(row)
  fireEvent.change(r.getByRole('textbox', { name: 'Literal text for both workers' }), {
    target: { value: text },
  })
  fireEvent.change(r.getByRole('textbox', { name: 'Instruction for A' }), {
    target: { value: 'Explain the change' },
  })
  fireEvent.change(r.getByRole('textbox', { name: 'Instruction for B' }), {
    target: { value: 'Make the change shorter' },
  })
  for (const box of r.getAllByRole('checkbox')) await h.user.click(box)
}
const start = (row: HTMLElement) => within(row).getByRole('button', { name: 'Start both workers' })
const action = (row: HTMLElement, name: string) => within(row).getByRole('button', { name })

test('shared composer checks capacity only on click; unavailable, old or single-pair configuration never grants a provider call', async () => {
  for (const capacity of [
    { kind: 'unavailable' },
    { kind: 'configured', maxGroups: 1 },
    { kind: 'configured', maxGroups: 3 },
  ]) {
    const h = fixture({ capacity })
    expect(h.provider).not.toHaveBeenCalled()
    await h.user.click(openButton())
    expect(h.matches(getParallelDraftCodingProjectCapacity)).toHaveLength(1)
    expect(h.matches(startParallelDraftCoding)).toHaveLength(0)
    expect(screen.queryByRole('combobox', { name: 'Registered project' })).toBeNull()
    h.unmount()
  }
})
test('two registered rows run independently, exact approved text / instructions, late starts and read-only proposals', async () => {
  const a = Promise.withResolvers<unknown>(),
    b = Promise.withResolvers<unknown>()
  const progress = Promise.withResolvers<unknown>()
  const h = fixture({
    router: async (method, params) => {
      if (method.name === startParallelDraftCoding.name)
        return (params as ParallelDraftCodingStartInput).projectId === alpha ? a.promise : b.promise
      if (method.name === advanceParallelDraftCoding.name) return progress.promise
      if (method.name === cancelParallelDraftCoding.name) return { cancelled: true }
      throw Error('Unexpected')
    },
  })
  await open(h)
  const first = await add(h, alpha),
    second = await add(h, beta)
  expect(prepare()).toHaveProperty('disabled', true)
  await fill(h, first, '  alpha\n literal ')
  await fill(h, second, 'beta literal')
  await h.user.click(start(first))
  await h.user.click(start(second))
  const requests = h
    .matches(startParallelDraftCoding)
    .map(([, v]) => v as ParallelDraftCodingStartInput)
  expect(requests).toHaveLength(2)
  const [p, q] = requests
  if (!p || !q) throw Error('Missing pair requests')
  expect(p).toMatchObject({
    projectId: alpha,
    approvedText: '  alpha\n literal ',
    tasks: [
      { instruction: 'Explain the change', acknowledged: true },
      { instruction: 'Make the change shorter', acknowledged: true },
    ],
  })
  expect(q).toMatchObject({ projectId: beta, approvedText: 'beta literal' })
  expect(q.sequence).toBeGreaterThan(p.sequence)
  expect(q.groupId).not.toBe(p.groupId)
  expect(h.matches(advanceParallelDraftCoding)).toHaveLength(0)
  await act(async () => b.resolve(waiting(q.groupId)))
  expect(within(first).queryByRole('button', { name: 'Continue worker A' })).toBeNull()
  await h.user.click(action(second, 'Continue worker A'))
  await act(async () => a.resolve(waiting(p.groupId)))
  await h.user.click(action(first, 'Stop worker A'))
  expect(h.matches(cancelParallelDraftCoding).map(([, v]) => v)).toEqual([
    { groupId: p.groupId, slot: 'a' },
  ])
  await h.user.click(action(first, 'Discard this pair'))
  expect(h.matches(cancelParallelDraftCoding).map(([, v]) => v)).toEqual([
    { groupId: p.groupId, slot: 'a' },
    { groupId: p.groupId, slot: 'b' },
  ])
  await act(async () =>
    progress.resolve({
      groupId: q.groupId,
      slot: 'a',
      oldText: q.approvedText,
      newText: 'new beta text',
      usage,
    }),
  )
  expect(within(second).getByText('new beta text')).toBeTruthy()
  expect(h.matches(advanceParallelDraftCoding).map(([, v]) => v)).toEqual([
    { groupId: q.groupId, slot: 'a' },
  ])
  expect(within(second).queryByRole('button', { name: /apply/i })).toBeNull()
  expect(h.overviewSnapshots).not.toHaveBeenCalled()
  expect(h.dispatch).not.toHaveBeenCalled()
})
test('an edited literal revokes both consents; editing an instruction revokes its own consent', async () => {
  const h = fixture()
  await open(h)
  const row = await add(h, alpha),
    r = within(row)
  await fill(h, row, 'initial')
  const [a, b] = r.getAllByRole('checkbox')
  if (!a || !b) throw Error('missing consents')
  fireEvent.change(r.getByRole('textbox', { name: 'Instruction for A' }), {
    target: { value: 'Different task' },
  })
  expect(a).toHaveProperty('checked', false)
  expect(b).toHaveProperty('checked', true)
  fireEvent.change(r.getByRole('textbox', { name: 'Literal text for both workers' }), {
    target: { value: 'changed' },
  })
  expect(b).toHaveProperty('checked', false)
  expect(start(row)).toHaveProperty('disabled', true)
  expect(h.matches(startParallelDraftCoding)).toHaveLength(0)
})
test.each(['visibility', 'registration', 'mode', 'reconnect', 'unmount'] as const)(
  'a pending pair cannot cross %s; no replay, no cancellation on a replacement link',
  async (kind) => {
    const pending = Promise.withResolvers<unknown>()
    const h = fixture({
      router: async (method) =>
        method.name === startParallelDraftCoding.name ? pending.promise : { cancelled: true },
    })
    await open(h)
    const row = await add(h, alpha)
    await fill(h, row, 'approved')
    await h.user.click(start(row))
    const req = h.matches(startParallelDraftCoding)[0]?.[1] as ParallelDraftCodingStartInput
    const link = h.connection.getState()
    act(() => {
      if (kind === 'visibility') {
        h.show(false)
        h.show(true)
      } else if (kind === 'registration') {
        h.confirm({ remove: [alpha] })
        h.confirm({ upsert: [project(alpha, 'Alpha workspace')] })
      } else if (kind === 'reconnect') {
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(link, true)
      } else if (kind === 'mode')
        fireEvent.change(screen.getByRole('combobox', { name: 'Run view' }), {
          target: { value: 'single' },
        })
      else h.unmount()
    })
    await act(async () => pending.resolve(waiting(req.groupId)))
    expect(screen.queryByRole('button', { name: 'Continue worker A' })).toBeNull()
    expect(h.matches(cancelParallelDraftCoding).map(([, v]) => v)).toEqual(
      kind === 'reconnect' ? [] : [{ groupId: req.groupId, slot: 'all' }],
    )
    expect(h.matches(startParallelDraftCoding)).toHaveLength(1)
    expect(h.matches(advanceParallelDraftCoding)).toHaveLength(0)
  },
)
test('only an actual shared, visible main route can check the server', async () => {
  const other = fixture({ projectId: alpha })
  expect(screen.queryByRole('button', { name: 'Check and open pair composer' })).toBeNull()
  other.unmount()
  for (const options of [{ visible: false }, { linked: false }]) {
    const h = fixture(options)
    expect(openButton()).toHaveProperty('disabled', true)
    await h.user.click(openButton())
    expect(h.provider).not.toHaveBeenCalled()
    h.unmount()
  }
})
test('a consent accessor hiding and showing the panel retires the old start before dispatch', async () => {
  const h = fixture()
  await open(h)
  const row = await add(h, alpha)
  await fill(h, row, 'approved')
  const box = within(row).getAllByRole('checkbox')[1] as HTMLInputElement
  const source = start(row)
  const own = Object.getOwnPropertyDescriptor(box, 'checked')
  const base = own ?? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')!
  let obtained = false
  Object.defineProperty(box, 'checked', {
    configurable: true,
    enumerable: base.enumerable ?? false,
    get() {
      const value = base.get!.call(box) as boolean
      if (!obtained) {
        obtained = true
        h.show(false)
        h.show(true)
      }
      return value
    },
    set: base.set!,
  })
  try {
    fireEvent.click(source)
    expect(obtained).toBe(true)
    expect(h.matches(startParallelDraftCoding)).toHaveLength(0)
  } finally {
    if (own) Object.defineProperty(box, 'checked', own)
    else Reflect.deleteProperty(box, 'checked')
  }
})
test('malformed or cross-group advance result is not a proposal; no automatic retry', async () => {
  const h = fixture({
    router: async (method, params) => {
      if (method.name === startParallelDraftCoding.name)
        return waiting((params as ParallelDraftCodingStartInput).groupId)
      if (method.name === advanceParallelDraftCoding.name)
        return { groupId: beta, slot: 'a', oldText: 'approved', newText: 'FOREIGN FIXTURE', usage }
      return { cancelled: true }
    },
  })
  await open(h)
  const row = await add(h, alpha)
  await fill(h, row, 'approved')
  await h.user.click(start(row))
  await h.user.click(action(row, 'Continue worker A'))
  expect(within(row).queryByText('FOREIGN FIXTURE')).toBeNull()
  expect(within(row).getByText('The request was not confirmed. No retry was sent.')).toBeTruthy()
  expect(h.matches(advanceParallelDraftCoding)).toHaveLength(1)
})

test('committing a Shared route switch revokes an old visible button before React unmounts the row', async () => {
  const h = fixture()
  await open(h)
  const row = await add(h, alpha)
  await fill(h, row, 'approved')
  const button = start(row)
  const picker = screen.getByRole('combobox', {
    name: resources.en.translation.shell.projectLayout.label,
  })
  act(() => {
    fireEvent.change(picker, { target: { value: beta } })
    expect(h.chosen).toHaveBeenCalledExactlyOnceWith(beta)
    expect(button.isConnected).toBe(true)
    button.click()
  })
  expect(h.matches(startParallelDraftCoding)).toHaveLength(0)
})

test('a repeated generated group ID never routes a second project to the first project’s group', async () => {
  const h = fixture()
  await open(h)
  const first = await add(h, alpha),
    second = await add(h, beta)
  await fill(h, first, 'first project')
  await fill(h, second, 'second project')
  vi.spyOn(crypto, 'randomUUID').mockReturnValue('81b33cb2-1099-46f8-8123-c01d43c48cfe')
  await h.user.click(start(first))
  await h.user.click(start(second))
  expect(h.matches(startParallelDraftCoding)).toHaveLength(1)
  await h.user.click(action(second, 'Discard this pair'))
  expect(h.matches(cancelParallelDraftCoding)).toHaveLength(0)
  expect(within(first).getByRole('button', { name: 'Continue worker A' })).toBeTruthy()
})

test('a cancel-method accessor replacing the physical link does not dispatch on the restored open-state object', async () => {
  const h = fixture()
  await open(h)
  const row = await add(h, alpha)
  await fill(h, row, 'approved')
  await h.user.click(start(row))
  const rpc = h.client.rpc
  const own = Object.getOwnPropertyDescriptor(rpc, 'call')!
  const original = rpc.call,
    link = h.connection.getState()
  let probed = false
  Object.defineProperty(rpc, 'call', {
    configurable: true,
    get() {
      if (!probed) {
        probed = true
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(link, true)
      }
      return original
    },
  })
  try {
    fireEvent.click(action(row, 'Stop worker A'))
    expect(probed).toBe(true)
    expect(h.matches(cancelParallelDraftCoding)).toHaveLength(0)
  } finally {
    Object.defineProperty(rpc, 'call', own)
  }
})

test('a group ID reserved by another coding surface cannot be sent or canceled here', async () => {
  const h = fixture()
  await open(h)
  const row = await add(h, alpha)
  await fill(h, row, 'approved')
  const connection = h.connection.getState()
  if (!writableCodingConnection(connection)) throw Error('Expected a writable fixture')
  const id = '81b33cb2-1099-46f8-8123-c01d43c48cfe'
  expect(reserveCodingRunId(connection, id)).toBe(true)
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(id)
  await h.user.click(start(row))
  await h.user.click(action(row, 'Discard this pair'))
  expect(h.matches(startParallelDraftCoding)).toHaveLength(0)
  expect(h.matches(cancelParallelDraftCoding)).toHaveLength(0)
})

test('mode change inside the final project-store probe retires an old visible Start before dispatch', async () => {
  let probes = 0
  let beforeDispatch = 0
  const baseline = fixture({
    router: async (method, params) => {
      if (method.name === startParallelDraftCoding.name) {
        beforeDispatch = probes
        return waiting((params as ParallelDraftCodingStartInput).groupId)
      }
      return { cancelled: true }
    },
  })
  await open(baseline)
  const baselineRow = await add(baseline, alpha)
  await fill(baseline, baselineRow, 'approved')
  const baselineStore = baseline.client.collection(projectsTopic)
  const baselineRead = baselineStore.getState
  const baselineSpy = vi.spyOn(baselineStore, 'getState').mockImplementation(() => {
    probes++
    return baselineRead()
  })
  await act(async () => {
    fireEvent.click(start(baselineRow))
  })
  expect(baseline.matches(startParallelDraftCoding)).toHaveLength(1)
  expect(beforeDispatch).toBeGreaterThan(0)
  baselineSpy.mockRestore()
  baseline.unmount()

  const h = fixture()
  await open(h)
  const row = await add(h, alpha)
  await fill(h, row, 'approved')
  const mode = screen.getByRole('combobox', { name: 'Run view' })
  const source = start(row)
  const store = h.client.collection(projectsTopic)
  const read = store.getState
  probes = 0
  let changed = false
  const spy = vi.spyOn(store, 'getState').mockImplementation(() => {
    if (++probes === beforeDispatch) {
      changed = true
      fireEvent.change(mode, { target: { value: 'single' } })
      expect(source.isConnected).toBe(true)
    }
    return read()
  })
  try {
    fireEvent.click(source)
    expect(changed).toBe(true)
    expect(h.matches(startParallelDraftCoding)).toHaveLength(0)
  } finally {
    spy.mockRestore()
  }
})
