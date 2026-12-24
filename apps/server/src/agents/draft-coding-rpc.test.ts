import {
  advanceDraftCoding,
  cancelDraftCoding,
  getDraftCodingAvailability,
  getDraftCodingStatus,
  getDraftCodingUsageSupport,
  startDraftCoding,
  type RpcServerMessage,
  type Scope,
  type DraftCodingStartInput,
} from '@braskit/contracts'
import { createRpcServer, type RpcConnection, type RpcConnectionLifetime } from '@braskit/rpc'
import { expect, test, vi } from 'vitest'
import { draftCodingMethods } from './draft-coding-rpc.ts'
import type { createDraftCodingRuns } from './draft-coding-runs.ts'

const projectId = '00000000-0000-4000-8000-000000000001'
const runId = '00000000-0000-4000-8000-000000000002'
const input = {
  projectId,
  runId,
  sequence: 1,
  acknowledged: true as const,
  instruction: 'Synthetic instruction',
  approvedText: 'Synthetic range',
}

function setup() {
  const runs = {
    configured: vi.fn(() => true),
    occupied: vi.fn(() => false),
    canAdmit: vi.fn(() => true),
    status: vi.fn((_projectId: string, _owner: RpcConnectionLifetime) => ({
      kind: 'none' as const,
    })),
    start: vi.fn(async (_input: DraftCodingStartInput, _owner: RpcConnectionLifetime) => ({
      kind: 'read_requested' as const,
      runId,
    })),
    advance: vi.fn(async (_runId: string, _owner: RpcConnectionLifetime) => ({
      kind: 'proposal' as const,
      runId,
      oldText: input.approvedText,
      newText: 'Synthetic replacement',
    })),
    cancel: vi.fn((_runId: string, _owner: RpcConnectionLifetime) => ({ cancelled: true })),
    committed: vi.fn(),
    close: vi.fn(),
  } satisfies ReturnType<typeof createDraftCodingRuns>
  const logger = { warn: vi.fn(), error: vi.fn() }
  const rpc = createRpcServer({
    methods: draftCodingMethods(runs),
    topics: [],
    position: () => 0,
    logger,
  })
  function link(scopes: Scope[]) {
    let receive: (text: string) => void = () => {}
    let disconnect: () => void = () => {}
    let next: ((message: RpcServerMessage) => void) | undefined
    let id = 0
    const wire: RpcConnection = {
      send(text) {
        const resolve = next
        next = undefined
        resolve?.(JSON.parse(text))
      },
      close() {},
      onMessage(listener) {
        receive = listener
      },
      onClose(listener) {
        disconnect = listener
      },
    }
    rpc.connect(wire, { id: 'same-session', scopes })
    return {
      call(method: string, params: unknown) {
        const response = new Promise<RpcServerMessage>((resolve) => {
          next = resolve
        })
        receive(JSON.stringify({ type: 'call', id: ++id, method, params }))
        return response
      },
      close: () => disconnect(),
    }
  }
  return { runs, logger, link }
}

test('availability is read-scoped; every mutation requires both read and write scope', async () => {
  const h = setup()
  for (const scopes of [[], ['read'], ['write'], ['admin']] as Scope[][]) {
    const link = h.link(scopes)
    const status = await link.call(getDraftCodingAvailability.name, {})
    expect(status).toMatchObject(
      scopes.includes('read')
        ? { ok: true, value: { configured: true } }
        : { ok: false, error: { code: 'forbidden' } },
    )
    expect(await link.call(getDraftCodingUsageSupport.name, {})).toMatchObject(
      scopes.includes('read')
        ? { ok: true, value: { supported: true } }
        : { ok: false, error: { code: 'forbidden' } },
    )
    for (const [method, params] of [
      [getDraftCodingStatus.name, { projectId }],
      [startDraftCoding.name, input],
      [advanceDraftCoding.name, { runId }],
      [cancelDraftCoding.name, { runId }],
    ] as const) {
      expect(await link.call(method, params)).toMatchObject({
        ok: false,
        error: { code: 'forbidden' },
      })
    }
    link.close()
  }
  expect(h.runs.configured).toHaveBeenCalledOnce()
  expect(h.runs.status).not.toHaveBeenCalled()
  expect(h.runs.start).not.toHaveBeenCalled()
  expect(h.runs.advance).not.toHaveBeenCalled()
  expect(h.runs.cancel).not.toHaveBeenCalled()
  expect(h.logger.error).not.toHaveBeenCalled()
})

test('invalid shapes never reach coding handlers; valid calls share only their exact transport owner', async () => {
  const h = setup()
  const first = h.link(['read', 'write'])
  const second = h.link(['read', 'write'])
  for (const broken of [
    { ...input, acknowledged: false },
    { ...input, sequence: 0 },
    { ...input, approvedText: 'x'.repeat(2001) },
    { ...input, instruction: 'x'.repeat(1001) },
    { ...input, arbitraryTool: 'synthetic' },
  ]) {
    expect(await first.call(startDraftCoding.name, broken)).toMatchObject({
      ok: false,
      error: { code: 'bad_request' },
    })
  }
  expect(await first.call(getDraftCodingUsageSupport.name, { projectId })).toMatchObject({
    ok: false,
    error: { code: 'bad_request' },
  })
  expect(await first.call(getDraftCodingStatus.name, { projectId, runId })).toMatchObject({
    ok: false,
    error: { code: 'bad_request' },
  })
  expect(h.runs.status).not.toHaveBeenCalled()
  expect(await first.call(advanceDraftCoding.name, { runId, unexpected: true })).toMatchObject({
    ok: false,
    error: { code: 'bad_request' },
  })
  expect(await first.call(cancelDraftCoding.name, { runId: 'invalid' })).toMatchObject({
    ok: false,
    error: { code: 'bad_request' },
  })
  expect(h.runs.start).not.toHaveBeenCalled()
  expect(h.runs.advance).not.toHaveBeenCalled()
  expect(h.runs.cancel).not.toHaveBeenCalled()
  expect(await first.call(startDraftCoding.name, input)).toMatchObject({
    ok: true,
    value: { kind: 'read_requested', runId },
  })
  expect(await first.call(advanceDraftCoding.name, { runId })).toMatchObject({
    ok: true,
    value: { kind: 'proposal' },
  })
  expect(await second.call(cancelDraftCoding.name, { runId })).toMatchObject({
    ok: true,
    value: { cancelled: true },
  })
  expect(await first.call(getDraftCodingStatus.name, { projectId })).toMatchObject({
    ok: true,
    value: { kind: 'none' },
  })
  expect(await second.call(getDraftCodingStatus.name, { projectId })).toMatchObject({
    ok: true,
    value: { kind: 'none' },
  })
  const firstOwner = h.runs.start.mock.calls[0]?.[1]
  const secondOwner = h.runs.cancel.mock.calls[0]?.[1]
  expect(firstOwner).toBe(h.runs.advance.mock.calls[0]?.[1])
  expect(firstOwner).not.toBe(secondOwner)
  expect(h.runs.status.mock.calls).toEqual([
    [projectId, firstOwner],
    [projectId, secondOwner],
  ])
  expect(h.logger.error).not.toHaveBeenCalled()
  first.close()
  second.close()
})
