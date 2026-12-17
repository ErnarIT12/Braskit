import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { test } from 'vitest'
import { createCodexProvider } from './codex-provider.ts'
import type { AgentTurn } from './provider.ts'

function fixture() {
  const abort = new AbortController()
  const events = new EventEmitter()
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const turn: AgentTurn = {
    sessionId: 'session',
    messageId: 'message',
    turnId: 'turn',
    cwd: '/projects/a project',
    text: '--sandbox danger-full-access\n$(not a command)\n',
    signal: abort.signal,
  }
  const calls: { cwd: string; argv: readonly string[] }[] = []
  let stops = 0
  let input = ''
  stdin.on('data', (data: Buffer) => (input += data.toString('utf8')))
  const provider = createCodexProvider((cwd, argv) => {
    calls.push({ cwd, argv })
    return {
      stdin,
      stdout,
      on: (event, listener) => events.on(event, listener),
      once: (event, listener) => events.once(event, listener),
      stop: () => stops++,
    }
  })
  return {
    abort,
    calls,
    events,
    stdin,
    stdout,
    turn,
    provider,
    input: () => input,
    stops: () => stops,
  }
}

test('uses an independent read-only turn with prompt on stdin, not in options', async () => {
  const f = fixture()
  const answer = f.provider.run(f.turn)
  assert.equal(f.provider.id, 'codex')
  assert.equal(f.calls.length, 1)
  const call = f.calls[0]
  assert.ok(call)
  assert.equal(call.cwd, f.turn.cwd)
  assert.deepEqual(call.argv.slice(0, 5), ['-a', 'never', 'exec', '--sandbox', 'read-only'])
  assert.ok(call.argv.includes('--ephemeral'))
  assert.ok(call.argv.includes('--ignore-user-config'))
  assert.equal(call.argv.at(-1), '-')
  assert.ok(!call.argv.includes(f.turn.text))
  assert.equal(f.input(), f.turn.text)
  const reply = Buffer.from('A 🌊 in two chunks\n')
  f.stdout.write(reply.subarray(0, 4))
  f.stdout.write(reply.subarray(4))
  f.events.emit('close', 0)
  assert.equal(await answer, 'A 🌊 in two chunks')
  f.abort.abort()
  assert.equal(f.stops(), 0)
})

test('does not launch an already cancelled turn', async () => {
  const f = fixture()
  f.abort.abort()
  await assert.rejects(f.provider.run(f.turn), /cancelled/)
  assert.equal(f.calls.length, 0)
})

test('cancellation stops the process once and ignores late errors', async () => {
  const f = fixture()
  const answer = f.provider.run(f.turn)
  f.abort.abort()
  f.events.emit('error', new Error('private CLI details'))
  f.events.emit('close', 0)
  await assert.rejects(answer, { message: 'Codex turn cancelled' })
  assert.equal(f.stops(), 1)
  assert.ok(f.stdin.destroyed && f.stdout.destroyed)
})

test('caps stdout by bytes, not characters', async () => {
  const f = fixture()
  const answer = f.provider.run(f.turn)
  f.stdout.write(Buffer.alloc(200_000, 65))
  assert.equal(f.stops(), 0)
  f.stdout.write('!')
  await assert.rejects(answer, /too large/)
  assert.equal(f.stops(), 1)
})

test('rejects an empty result or a failed exit even with partial stdout', async () => {
  for (const code of [0, 1, null]) {
    const f = fixture()
    const answer = f.provider.run(f.turn)
    f.stdout.write(code === 0 ? '\n  ' : 'private partial output')
    f.events.emit('close', code)
    await assert.rejects(answer, { message: 'Codex turn failed' })
  }
})

test('does not propagate native launch errors or stdin failures', async () => {
  const f = fixture()
  const missing = createCodexProvider(() => {
    throw new Error('private local path')
  })
  await assert.rejects(missing.run(f.turn), { message: 'Codex CLI is unavailable' })
  const answer = f.provider.run(f.turn)
  f.stdin.emit('error', new Error('private input'))
  await assert.rejects(answer, { message: 'Codex turn failed' })
  assert.equal(f.stops(), 1)
})
