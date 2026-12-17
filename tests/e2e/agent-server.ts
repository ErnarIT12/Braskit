import { fork } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'

const entry = fileURLToPath(new URL('../../apps/server/src/test-agent-server.ts', import.meta.url))

// The real desktop discovers this server over its normal authenticated loopback bootstrap.
// Launching a source fixture keeps the test tooling independent of the server package.
export async function launchAgentFixture(home: string) {
  const child = fork(entry, [home], {
    execArgv: [],
    env: { ...process.env, NODE_ENV: 'test', BRASKIT_REVIEW_API_KEY: '', BRASKIT_REVIEW_MODEL: '' },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  const exited = once(child, 'close')
  let ready: unknown
  try {
    ready = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(12_000) }).then(
        (args) => args[0] as unknown,
      ),
      exited.then(() => null),
    ])
  } catch (error) {
    child.kill()
    throw new Error('Agent fixture readiness timed out', { cause: error })
  }
  if (ready !== 'ready') throw new Error('Agent fixture exited before readiness')
  return {
    release(outcome: 'complete' | 'fail') {
      child.send(outcome)
    },
    async close() {
      if (child.connected) child.send('shutdown')
      const deadline = setTimeout(() => child.kill(), 5_000)
      try {
        const [code] = await exited
        if (code !== 0) throw new Error('Agent fixture failed to stop cleanly')
      } finally {
        clearTimeout(deadline)
      }
    },
  }
}
