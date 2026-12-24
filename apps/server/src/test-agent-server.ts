// Source-only fixture, launched by the Electron E2E runner, not a product entry point.
import metadata from '../package.json' with { type: 'json' }
import { startServer } from './server.ts'

type Outcome = 'complete' | 'fail'
const home = process.argv[2]
const parallel = process.argv[3] === 'parallel'
if (
  process.env.NODE_ENV !== 'test' ||
  process.argv.length !== (parallel ? 4 : 3) ||
  !home ||
  !process.send ||
  !process.connected
)
  throw new Error('The E2E fixture requires a dedicated home and a test IPC channel')

const pending = new Map<number, (outcome: Outcome) => void>()
let calls = 0
process.on('message', (message: unknown) => {
  if (!parallel && (message === 'complete' || message === 'fail')) {
    pending.values().next().value?.(message)
  }
  if (
    parallel &&
    message !== null &&
    typeof message === 'object' &&
    'call' in message &&
    typeof message.call === 'number' &&
    'outcome' in message &&
    (message.outcome === 'complete' || message.outcome === 'fail')
  ) {
    pending.get(message.call)?.(message.outcome)
  }
})

const server = await startServer({
  home,
  version: metadata.version,
  agentProvider: {
    id: 'openai-review',
    // Intentionally never inspect the text, path, project or environment. This fixture can
    // only wait in memory and return a fixed string or error. No subprocess, tools or I/O.
    async run({ signal, onTextDelta, onReviewTokenReport }) {
      const call = ++calls
      if (pending.size >= (parallel ? 2 : 1)) {
        if (parallel) process.send?.({ kind: 'provider', call, pending: pending.size })
        throw new Error('Unexpected concurrent fixture request')
      }
      signal.throwIfAborted()
      const gate = Promise.withResolvers<Outcome>()
      pending.set(call, gate.resolve)
      if (parallel) process.send?.({ kind: 'provider', call, pending: pending.size })
      const abort = () => gate.reject(new Error('Fixture aborted'))
      signal.addEventListener('abort', abort, { once: true })
      try {
        const first = 'Deterministic reply'
        const second = ' from the desktop test.'
        onTextDelta?.(first)
        if ((await gate.promise) === 'fail') throw new Error('fixture-internal-error-marker')
        onTextDelta?.(second)
        // In this explicit parallel test fixture only, a successful response reports
        // fixed measured values. Failed and ordinary fixture runs remain unmeasured.
        if (parallel) onReviewTokenReport?.({ kind: 'reported', inputTokens: 3, outputTokens: 4 })
        return first + second
      } finally {
        pending.delete(call)
        signal.removeEventListener('abort', abort)
      }
    },
  },
})
let closing: Promise<void> | undefined
function close() {
  return (closing ??= server
    .close()
    .catch(() => {
      process.exitCode = 1
    })
    .finally(() => {
      if (process.connected) process.disconnect?.()
    }))
}
process.on('message', (message: unknown) => {
  if (message === 'shutdown') void close()
})
process.once('disconnect', () => void close())
if (!process.connected) await close()
else if (parallel) process.send({ kind: 'ready', url: server.wsUrl, token: server.token })
else process.send('ready')
