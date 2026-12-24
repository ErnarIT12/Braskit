// Source-only fixture with four isolated actual adapters and injected, gated responses.
import assert from 'node:assert/strict'
import { isAbsolute } from 'node:path'
import metadata from '../package.json' with { type: 'json' }
import { createOpenAIDraftCodingProvider } from './agents/draft-coding-provider.ts'
import { startServer } from './server.ts'

const home = process.argv[2]
if (
  process.env.NODE_ENV !== 'test' ||
  process.argv.length !== 3 ||
  !home ||
  !isAbsolute(home) ||
  !process.send ||
  !process.connected
)
  throw Error('Parallel Draft Coding fixture requires a dedicated absolute home and test IPC')

const tasks = {
  a: 'Synthetic Alpha first task',
  b: 'Synthetic Alpha second task',
  c: 'Synthetic Beta first task',
  d: 'Synthetic Beta second task',
}
const alpha = '<alpha-literal>'
const beta = '<beta-literal>'
const env = {
  BRASKIT_DRAFT_CODING_ENABLE: '1',
  BRASKIT_DRAFT_CODING_API_KEY: 'fixture-only-key',
  BRASKIT_DRAFT_CODING_MODEL: 'fixture-model',
}
type Slot = 'a' | 'b' | 'c' | 'd'
type Stage = 'read' | 'proposal'
type Pending = { resolve(value: Response): void; reject(reason: unknown): void; response: Response }
const held = new Map<string, Pending>()
let stopped = false

function lane(slot: Slot) {
  const approved = slot === 'a' || slot === 'b' ? alpha : beta
  const foreign = approved === alpha ? beta : alpha
  const readCall = {
    type: 'function_call',
    id: 'fc_read_' + slot,
    call_id: 'call_read_' + slot,
    status: 'completed',
    name: 'read_approved_range',
    arguments: '{}',
  }
  const proposalCall = {
    type: 'function_call',
    id: 'fc_proposal_' + slot,
    call_id: 'call_proposal_' + slot,
    status: 'completed',
    name: 'propose_exact_edit',
    arguments: JSON.stringify({ old_text: approved, new_text: 'updated <' + slot + '>' }),
  }
  let calls = 0
  let firstInput: unknown[] | null = null
  const request: typeof fetch = async (url, init) => {
    assert.equal(stopped, false)
    assert.equal(url, 'https://api.openai.com/v1/responses')
    assert.ok(init)
    assert.equal(init.method, 'POST')
    assert.equal(init.redirect, 'error')
    assert.equal(init.signal?.aborted, false)
    const headers = new Headers(init.headers)
    assert.equal(headers.get('Authorization'), 'Bearer fixture-only-key')
    assert.equal(headers.get('Content-Type'), 'application/json')
    assert.equal(headers.get('Accept'), 'application/json')
    assert.equal(typeof init.body, 'string')
    const raw = init.body as string
    for (const marker of [
      'fixture-only-key',
      'source.txt',
      'Synthetic Alpha Project',
      'Synthetic Beta Project',
      'untouched',
      foreign,
      ...Object.entries(tasks)
        .filter(([key]) => key !== slot)
        .map(([, value]) => value),
    ])
      assert.equal(raw.includes(marker), false)
    const body = JSON.parse(raw)
    assert.deepEqual(
      Object.keys(body).sort(),
      [
        'model',
        'input',
        'store',
        'stream',
        'parallel_tool_calls',
        'tools',
        'tool_choice',
        'include',
        'max_output_tokens',
      ].sort(),
    )
    assert.equal(body.model, 'fixture-model')
    for (const field of ['store', 'stream', 'parallel_tool_calls']) assert.equal(body[field], false)
    assert.deepEqual(body.include, ['reasoning.encrypted_content'])
    assert.equal(body.tools.length, 1)
    assert.equal(body.tools[0].type, 'function')
    assert.equal(body.tools[0].strict, true)
    const call = ++calls
    assert.ok(call <= 2, 'Unexpected third lane request')
    const stage: Stage = call === 1 ? 'read' : 'proposal'
    let response: Response
    if (stage === 'read') {
      assert.deepEqual(body.tool_choice, { type: 'function', name: 'read_approved_range' })
      assert.equal(body.tools[0].name, 'read_approved_range')
      assert.deepEqual(body.tools[0].parameters, {
        type: 'object',
        properties: {},
        required: [],
        additionalProperties: false,
      })
      assert.equal(body.max_output_tokens, 1024)
      assert.equal(body.input.length, 2)
      assert.deepEqual(Object.keys(body.input[0]).sort(), ['content', 'role'])
      assert.equal(body.input[0].role, 'developer')
      assert.equal(typeof body.input[0].content, 'string')
      assert.deepEqual(body.input[1], { role: 'user', content: tasks[slot] })
      assert.equal(raw.includes(approved), false)
      firstInput = body.input
      response = Response.json({
        status: 'completed',
        output: [readCall],
        usage: { input_tokens: slot === 'a' ? 11 : 31, output_tokens: slot === 'a' ? 2 : 5 },
      })
    } else {
      assert.ok(firstInput)
      assert.deepEqual(body.tool_choice, { type: 'function', name: 'propose_exact_edit' })
      assert.equal(body.tools[0].name, 'propose_exact_edit')
      assert.deepEqual(body.tools[0].parameters, {
        type: 'object',
        properties: {
          old_text: { type: 'string', description: 'The exact approved fragment as read.' },
          new_text: { type: 'string', description: 'The literal proposed replacement.' },
        },
        required: ['old_text', 'new_text'],
        additionalProperties: false,
      })
      assert.equal(body.max_output_tokens, 4096)
      assert.deepEqual(body.input, [
        ...firstInput,
        readCall,
        {
          type: 'function_call_output',
          call_id: readCall.call_id,
          output: JSON.stringify({ text: approved }),
        },
      ])
      response = Response.json({
        status: 'completed',
        output: [proposalCall],
        usage: { input_tokens: slot === 'a' ? 19 : 7, output_tokens: slot === 'a' ? 4 : 3 },
      })
    }
    const gate = Promise.withResolvers<Response>()
    const id = slot + ':' + stage
    assert.equal(held.has(id), false)
    held.set(id, { resolve: gate.resolve, reject: gate.reject, response })
    process.send?.({ kind: 'parallel-request', slot, stage, call })
    // Deliberately wait for parent IPC, even after abort, to exercise the raw lease.
    return gate.promise
  }
  const provider = createOpenAIDraftCodingProvider(env, request)
  if (!provider) throw Error('Synthetic parallel adapter unavailable')
  return provider
}

const a = lane('a')
const b = lane('b')
const c = lane('c')
const d = lane('d')
const solo = createOpenAIDraftCodingProvider(env, async () => {
  process.send?.({ kind: 'unexpected-solo-request' })
  throw Error('Solo provider must not be called in the parallel fixture')
})
if (!solo) throw Error('Synthetic solo admission adapter unavailable')
const server = await startServer({
  home,
  version: metadata.version,
  draftCodingProvider: solo,
  parallelDraftCodingProviders: [a, b],
  secondParallelDraftCodingProviders: [c, d],
})
let closing: Promise<void> | undefined
function close() {
  stopped = true
  for (const wait of held.values()) wait.reject(Error('Fixture stopped'))
  held.clear()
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
  if (message === 'shutdown') {
    void close()
    return
  }
  if (
    typeof message !== 'object' ||
    message === null ||
    !('kind' in message) ||
    message.kind !== 'release'
  )
    throw Error('Unexpected fixture control')
  if (
    !('slot' in message) ||
    !('stage' in message) ||
    (message.slot !== 'a' &&
      message.slot !== 'b' &&
      message.slot !== 'c' &&
      message.slot !== 'd') ||
    (message.stage !== 'read' && message.stage !== 'proposal')
  )
    throw Error('Invalid fixture release target')
  const id = message.slot + ':' + message.stage
  const gate = held.get(id)
  if (!gate) throw Error('No started gated request for release')
  held.delete(id)
  gate.resolve(gate.response)
})
process.once('disconnect', () => void close())
if (!process.connected) await close()
else process.send({ kind: 'ready', url: server.wsUrl, token: server.token })
