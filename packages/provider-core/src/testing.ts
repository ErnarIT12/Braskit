// A provider for tests: it does nothing on its own. The test reads what was asked of it and
// decides what it reports.
import type {
  Capabilities,
  ModelInfo,
  ProviderId,
  ProviderStatus,
  RequestResponse,
} from '@braskit/contracts'
import type { ProviderEvent } from './events.ts'
import {
  type CloseReason,
  type InterruptReceipt,
  type OutgoingMessage,
  type ProviderAdapter,
  ProviderError,
  type ProviderSession,
  type SessionConfig,
  type SessionOptions,
} from './types.ts'

export type FakeSession = {
  readonly options: SessionOptions
  readonly sent: OutgoingMessage[]
  readonly responses: Array<{ requestKey: string; response: RequestResponse }>
  readonly configs: SessionConfig[]
  interrupts: number
  // The reason of the first `close`.
  closed: CloseReason | null
  killedNow: boolean
  // Events are not checked against the schema, so a test can send a broken one.
  emit(event: ProviderEvent): void
  // Ends the events without `session_closed`, as when the process disappears.
  end(): void
  interruptReceipt: InterruptReceipt
  // The next `send` rejects with it, once.
  failNextSend: ProviderError | null
  // The same for the next `respond`, such as `unknown_request`.
  failNextRespond: ProviderError | null
}

export type FakeProvider = {
  adapter: ProviderAdapter
  sessions: FakeSession[]
  status: ProviderStatus
  models: ModelInfo[]
  // `openSession` rejects with it for as long as it is set.
  failOpen: ProviderError | null
}

function defaultCapabilities(): Capabilities {
  return {
    transcript: 'structured',
    resume: true,
    fork: false,
    rollback: false,
    steer: 'between_tools',
    interrupt: true,
    approvals: true,
    questions: true,
    planMode: true,
    images: false,
    subagents: true,
    usage: 'cost',
    rateLimitSignals: true,
    modelSwitch: true,
    effortSwitch: true,
    permissionModes: [
      { id: 'default', risk: 'supervised' },
      { id: 'acceptEdits', risk: 'edits' },
      { id: 'plan', risk: 'plan' },
    ],
  }
}

// A queue with one consumer, which gets what was emitted and then the end.
function createEvents() {
  const queue: ProviderEvent[] = []
  let ended = false
  let consumed = false
  let wake = () => {}

  async function* read() {
    for (;;) {
      const event = queue.shift()
      if (event) yield event
      else if (ended) return
      else await new Promise<void>((resolve) => (wake = resolve))
    }
  }

  const iterable: AsyncIterable<ProviderEvent> = {
    [Symbol.asyncIterator]() {
      if (consumed) throw new Error('The events of a session have one consumer')
      consumed = true
      return read()
    },
  }

  return {
    iterable,
    get ended() {
      return ended
    },
    push(event: ProviderEvent) {
      if (ended) return
      queue.push(event)
      wake()
    },
    end() {
      ended = true
      wake()
    },
  }
}

function createSession(options: SessionOptions) {
  const events = createEvents()
  const record: FakeSession = {
    options,
    sent: [],
    responses: [],
    configs: [],
    interrupts: 0,
    closed: null,
    killedNow: false,
    emit: events.push,
    end: events.end,
    interruptReceipt: { stillQueued: [], cancelled: [] },
    failNextSend: null,
    failNextRespond: null,
  }

  function assertOpen() {
    if (record.closed !== null || events.ended)
      throw new ProviderError('session_closed', 'The session is closed', false)
  }

  const session: ProviderSession = {
    events: events.iterable,
    async send(message) {
      assertOpen()
      const failure = record.failNextSend
      record.failNextSend = null
      if (failure) throw failure
      record.sent.push(message)
    },
    async interrupt() {
      assertOpen()
      record.interrupts++
      return record.interruptReceipt
    },
    async respond(requestKey, response) {
      assertOpen()
      const failure = record.failNextRespond
      record.failNextRespond = null
      if (failure) throw failure
      record.responses.push({ requestKey, response })
    },
    async configure(config) {
      assertOpen()
      record.configs.push(config)
      return { ...config }
    },
    async close(reason) {
      if (record.closed !== null) return
      record.closed = reason
      events.push({ type: 'session_closed', reason: 'requested' })
      events.end()
    },
    killNow() {
      record.killedNow = true
    },
  }

  return { record, session }
}

export function createFakeProvider(
  options: { id?: ProviderId; capabilities?: Partial<Capabilities> } = {},
): FakeProvider {
  const adapter: ProviderAdapter = {
    id: options.id ?? 'claude',
    capabilities: { ...defaultCapabilities(), ...options.capabilities },
    probe: async () => fake.status,
    listModels: async () => fake.models,
    async openSession(sessionOptions) {
      if (fake.failOpen) throw fake.failOpen
      const { record, session } = createSession(sessionOptions)
      fake.sessions.push(record)
      return session
    },
  }
  const fake: FakeProvider = {
    adapter,
    sessions: [],
    status: {
      installed: true,
      version: '1.0.0',
      executablePath: null,
      auth: 'unknown',
      problems: [],
      checkedAt: '2026-01-01T00:00:00.000Z',
    },
    models: [],
    failOpen: null,
  }
  return fake
}
