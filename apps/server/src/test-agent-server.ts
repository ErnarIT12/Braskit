// Source-only fixture, launched by the Electron E2E runner, not a product entry point.
import metadata from '../package.json' with { type: 'json' }
import { startServer } from './server.ts'

type Outcome = 'complete' | 'fail'
const home = process.argv[2]
if (
  process.env.NODE_ENV !== 'test' ||
  process.argv.length !== 3 ||
  !home ||
  !process.send ||
  !process.connected
)
  throw new Error('The E2E fixture requires a dedicated home and a test IPC channel')

let settle: ((outcome: Outcome) => void) | undefined
process.on('message', (message: unknown) => {
  if (message === 'complete' || message === 'fail') settle?.(message)
})

const server = await startServer({
  home,
  version: metadata.version,
  agentProvider: {
    id: 'openai-review',
    // Intentionally never inspect the text, path, project or environment. This fixture can
    // only wait in memory and return a fixed string or error. No subprocess, tools or I/O.
    async run({ signal, onTextDelta }) {
      if (settle) throw new Error('Unexpected concurrent fixture request')
      signal.throwIfAborted()
      const gate = Promise.withResolvers<Outcome>()
      settle = gate.resolve
      const abort = () => gate.reject(new Error('Fixture aborted'))
      signal.addEventListener('abort', abort, { once: true })
      try {
        const first = 'Deterministic reply'
        const second = ' from the desktop test.'
        onTextDelta?.(first)
        if ((await gate.promise) === 'fail') throw new Error('fixture-internal-error-marker')
        onTextDelta?.(second)
        return first + second
      } finally {
        settle = undefined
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
else process.send('ready')
