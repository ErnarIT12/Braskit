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
  const ready = await Promise.race([
    once(child, 'message').then((args) => args[0] as unknown),
    exited.then(() => null),
  ])
  if (ready !== 'ready') throw new Error('Agent fixture did not start')
  return {
    release(outcome: 'complete' | 'fail') {
      child.send(outcome)
    },
    async close() {
      if (child.connected) child.disconnect()
      const [code] = await exited
      if (code !== 0) throw new Error('Agent fixture failed to stop cleanly')
    },
  }
}
