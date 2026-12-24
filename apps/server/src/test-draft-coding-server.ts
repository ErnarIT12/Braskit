// Source-only fixture, never a product or packaged entry point.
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
  throw Error('Draft Coding fixture requires a dedicated absolute home and test IPC')

const instruction = 'Replace only the selected expression'
const approved = '<old>'
const next = 'updated <b>'
const readCall = {
  type: 'function_call',
  id: 'fc_1',
  call_id: 'call_1',
  status: 'completed',
  name: 'read_approved_range',
  arguments: '{}',
}
const proposalCall = {
  type: 'function_call',
  id: 'fc_2',
  call_id: 'call_2',
  status: 'completed',
  name: 'propose_exact_edit',
  arguments: JSON.stringify({ old_text: approved, new_text: next }),
}
let calls = 0
let firstInput: unknown[] | null = null
const request: typeof fetch = async (url, init) => {
  const call = ++calls
  process.send?.({
    kind: 'coding-request',
    call,
    stage: call === 1 ? 'read' : call === 2 ? 'proposal' : 'unexpected',
  })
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
  for (const privateMarker of ['source.txt', 'Synthetic coding project', 'fixture-only-key'])
    assert.equal((init.body as string).includes(privateMarker), false)
  const body = JSON.parse(init.body as string)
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
  if (call === 1) {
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
    assert.equal(typeof body.input[0].content, 'string')
    assert.deepEqual(Object.keys(body.input[0]).sort(), ['content', 'role'])
    assert.equal(body.input[0].role, 'developer')
    assert.deepEqual(body.input[1], { role: 'user', content: instruction })
    assert.equal((init.body as string).includes(approved), false)
    assert.equal((init.body as string).includes('untouched'), false)
    firstInput = body.input
    return Response.json({
      status: 'completed',
      output: [readCall],
      usage: { input_tokens: 11, output_tokens: 2, total_tokens: 13 },
    })
  }
  assert.equal(call, 2)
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
    { type: 'function_call_output', call_id: 'call_1', output: JSON.stringify({ text: approved }) },
  ])
  assert.equal((init.body as string).includes('untouched'), false)
  return Response.json({
    status: 'completed',
    output: [proposalCall],
    usage: { input_tokens: 19, output_tokens: 4, total_tokens: 23 },
  })
}
const provider = createOpenAIDraftCodingProvider(
  {
    BRASKIT_DRAFT_CODING_ENABLE: '1',
    BRASKIT_DRAFT_CODING_API_KEY: 'fixture-only-key',
    BRASKIT_DRAFT_CODING_MODEL: 'fixture-model',
  },
  request,
)
if (!provider) throw Error('Synthetic Draft Coding adapter unavailable')
const server = await startServer({ home, version: metadata.version, draftCodingProvider: provider })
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
else process.send({ kind: 'ready', url: server.wsUrl, token: server.token })
