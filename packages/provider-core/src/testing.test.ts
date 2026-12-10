import { Capabilities, ModelInfo, ProviderStatus } from '@braskit/contracts'
import { describe, expect, test } from 'vitest'
import type { ProviderEvent } from './events.ts'
import { createFakeProvider } from './testing.ts'
import { type AbortSignalLike, ProviderError, type SessionOptions } from './types.ts'

const options: SessionOptions = {
  sessionId: 'session-1',
  cwd: '/work',
  projectRoot: '/work',
  resume: null,
  model: null,
  effort: null,
  permissionMode: 'default',
  mcpServers: {},
  env: {},
}
const signal: AbortSignalLike = {
  aborted: false,
  addEventListener() {},
  removeEventListener() {},
}
const started: ProviderEvent = { type: 'turn_started' }
const closed: ProviderEvent = { type: 'session_closed', reason: 'requested' }
const turn = { messageId: 'message-1', text: 'hello', delivery: 'turn' } as const
const denial = { type: 'approval', decision: 'deny', message: null, interrupt: false } as const

async function open() {
  const fake = createFakeProvider()
  const session = await fake.adapter.openSession(options)
  const record = fake.sessions[0]
  if (!record) throw new Error('The session was not recorded')
  return { fake, session, record }
}

async function collect(events: AsyncIterable<ProviderEvent>) {
  const all: ProviderEvent[] = []
  for await (const event of events) all.push(event)
  return all
}

describe('adapter', () => {
  test('is a Claude with valid capabilities and status by default', async () => {
    const { adapter, status } = createFakeProvider()
    expect(adapter.id).toBe('claude')
    expect(Capabilities.parse(adapter.capabilities)).toEqual(adapter.capabilities)
    expect(ProviderStatus.parse(status)).toEqual(status)
    await expect(adapter.probe(signal)).resolves.toBe(status)
    await expect(adapter.listModels(signal)).resolves.toEqual([])
  })

  test('takes another id and some other capabilities', () => {
    const { adapter } = createFakeProvider({ id: 'acp:test', capabilities: { steer: null } })
    expect(adapter.id).toBe('acp:test')
    expect(adapter.capabilities).toMatchObject({ steer: null, interrupt: true })
  })

  test('reports the status and models the test sets later', async () => {
    const fake = createFakeProvider()
    const model = ModelInfo.parse({
      id: 'model-a',
      label: 'Model A',
      efforts: [],
      defaultEffort: null,
      contextWindow: null,
      isDefault: true,
    })
    fake.status = { ...fake.status, installed: false }
    fake.models = [model]
    await expect(fake.adapter.probe(signal)).resolves.toMatchObject({ installed: false })
    await expect(fake.adapter.listModels(signal)).resolves.toEqual([model])
  })

  test('records every session with its options', async () => {
    const fake = createFakeProvider()
    await fake.adapter.openSession(options)
    await fake.adapter.openSession({ ...options, sessionId: 'session-2' })
    expect(fake.sessions.map((session) => session.options.sessionId)).toEqual([
      'session-1',
      'session-2',
    ])
  })

  test('opens no session while failOpen is set', async () => {
    const fake = createFakeProvider()
    fake.failOpen = new ProviderError('not_installed', 'Not found', false)
    await expect(fake.adapter.openSession(options)).rejects.toBe(fake.failOpen)
    await expect(fake.adapter.openSession(options)).rejects.toBe(fake.failOpen)
    expect(fake.sessions).toEqual([])
    fake.failOpen = null
    await fake.adapter.openSession(options)
    expect(fake.sessions).toHaveLength(1)
  })
})

describe('events', () => {
  test('come out in the order they were emitted, until the end', async () => {
    const { session, record } = await open()
    const events: ProviderEvent[] = [
      started,
      { type: 'session_error', code: 'crashed', message: 'Gone', retryable: true },
    ]
    for (const event of events) record.emit(event)
    record.end()
    record.emit(started)
    await expect(collect(session.events)).resolves.toEqual(events)
  })

  test('reach a consumer that is already waiting', async () => {
    const { session, record } = await open()
    const reader = session.events[Symbol.asyncIterator]()
    const first = reader.next()
    record.emit(started)
    await expect(first).resolves.toEqual({ done: false, value: started })
    const last = reader.next()
    record.end()
    await expect(last).resolves.toMatchObject({ done: true })
  })

  test('have one consumer', async () => {
    const { session } = await open()
    session.events[Symbol.asyncIterator]()
    expect(() => session.events[Symbol.asyncIterator]()).toThrow('one consumer')
  })

  test('pass an event the schema does not allow', async () => {
    const { session, record } = await open()
    const invalid = { type: 'text_delta', text: '' } as unknown as ProviderEvent
    record.emit(invalid)
    record.end()
    await expect(collect(session.events)).resolves.toEqual([invalid])
  })
})

describe('calls', () => {
  test('are recorded', async () => {
    const { session, record } = await open()
    await session.send(turn)
    await session.respond('request-1', denial)
    await session.configure({ model: 'model-b' })
    expect(record.sent).toEqual([turn])
    expect(record.responses).toEqual([{ requestKey: 'request-1', response: denial }])
    expect(record.configs).toEqual([{ model: 'model-b' }])
  })

  test('configure resolves to what the call applied', async () => {
    const { session } = await open()
    await expect(session.configure({ effort: null, permissionMode: 'plan' })).resolves.toEqual({
      effort: null,
      permissionMode: 'plan',
    })
  })

  test('failNextSend fails one send, which is not recorded', async () => {
    const { session, record } = await open()
    const error = new ProviderError('stream_closed', 'Closed', true)
    record.failNextSend = error
    await expect(session.send(turn)).rejects.toBe(error)
    expect(record.sent).toEqual([])
    expect(record.failNextSend).toBeNull()
    await session.send(turn)
    expect(record.sent).toEqual([turn])
  })

  test('failNextRespond fails one response, which is not recorded', async () => {
    const { session, record } = await open()
    const error = new ProviderError('unknown_request', 'No such request', false)
    record.failNextRespond = error
    await expect(session.respond('request-1', denial)).rejects.toBe(error)
    expect(record.responses).toEqual([])
    expect(record.failNextRespond).toBeNull()
    await session.respond('request-2', denial)
    expect(record.responses).toEqual([{ requestKey: 'request-2', response: denial }])
  })

  test('interrupt counts and returns the receipt the test sets', async () => {
    const { session, record } = await open()
    await expect(session.interrupt()).resolves.toEqual({ stillQueued: [], cancelled: [] })
    record.interruptReceipt = { stillQueued: ['message-1'], cancelled: ['message-2'] }
    await expect(session.interrupt()).resolves.toEqual(record.interruptReceipt)
    expect(record.interrupts).toBe(2)
  })
})

describe('close', () => {
  test('records the reason, reports it and ends the events once', async () => {
    const { session, record } = await open()
    expect(record.closed).toBeNull()
    await session.close('idle')
    await session.close('shutdown')
    expect(record.closed).toBe('idle')
    await expect(collect(session.events)).resolves.toEqual([closed])
  })

  test.each(['close', 'end'] as const)('after %s the session takes no calls', async (how) => {
    const { session, record } = await open()
    if (how === 'close') await session.close('user')
    else record.end()
    const refused = { code: 'session_closed' }
    await expect(session.send(turn)).rejects.toMatchObject(refused)
    await expect(session.respond('request-1', denial)).rejects.toMatchObject(refused)
    await expect(session.configure({})).rejects.toMatchObject(refused)
    await expect(session.interrupt()).rejects.toMatchObject(refused)
    expect([record.sent, record.responses, record.configs, record.interrupts]).toEqual([
      [],
      [],
      [],
      0,
    ])
  })

  test('killNow is recorded and reports nothing', async () => {
    const { session, record } = await open()
    expect(record.killedNow).toBe(false)
    session.killNow?.()
    session.killNow?.()
    record.end()
    expect(record.killedNow).toBe(true)
    expect(record.closed).toBeNull()
    await expect(collect(session.events)).resolves.toEqual([])
  })
})
