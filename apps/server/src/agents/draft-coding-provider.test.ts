import assert from 'node:assert/strict'
import { test } from 'vitest'
import {
  createOpenAIDraftCodingProvider,
  type DraftCodingReadTicket,
} from './draft-coding-provider.ts'
import { PROPOSE_EXACT_EDIT, READ_APPROVED_RANGE } from './draft-coding-responses.ts'

const env = {
  BRASKIT_DRAFT_CODING_ENABLE: '1',
  BRASKIT_DRAFT_CODING_API_KEY: 'dedicated-test-key',
  BRASKIT_DRAFT_CODING_MODEL: 'chosen-model',
  BRASKIT_REVIEW_API_KEY: 'review-only-key',
  OPENAI_API_KEY: 'ambient-key',
  OPENAI_BASE_URL: 'https://never-used.example',
}
const instruction = 'Replace only the expression'
const selected = ' let xyz = "😀";\n'
const next = ' let xyz = "improved";\n'
const failure = /Draft coding request failed\./
const signal = new AbortController().signal
const begin = () => ({ instruction, approvedText: selected, signal })
const makeCall = (name: string, args: string, index = 1) => ({
  type: 'function_call',
  id: 'fc_' + index,
  call_id: 'call_' + index,
  status: 'completed',
  name,
  arguments: args,
})
const reasoning = {
  id: 'rs_one',
  type: 'reasoning',
  summary: [{ type: 'summary_text', text: 'Opaque provider metadata' }],
  encrypted_content: 'encrypted_data=',
}
const readCall = makeCall(READ_APPROVED_RANGE, '{}')
const proposalCall = makeCall(
  PROPOSE_EXACT_EDIT,
  JSON.stringify({ old_text: selected, new_text: next }),
  2,
)
const json = (output: unknown[], usage?: unknown) =>
  Response.json({ status: 'completed', output, ...(usage === undefined ? {} : { usage }) })
const readUsage = { input_tokens: 11, output_tokens: 2, total_tokens: 13 }
const proposalUsage = { input_tokens: 19, output_tokens: 4, total_tokens: 23 }
const reportedRead = { kind: 'reported', inputTokens: 11, outputTokens: 2 }
const reportedProposal = { kind: 'reported', inputTokens: 19, outputTokens: 4 }
const unavailable = { kind: 'unavailable' }
const read = () => json([reasoning, readCall], readUsage)
const proposal = () => json([proposalCall], proposalUsage)

test('requires explicit independent enabled settings and defaults to no provider', () => {
  const unavailable: typeof fetch = async () => assert.fail('must not send')
  for (const value of [
    {},
    { OPENAI_API_KEY: 'ambient-key' },
    { BRASKIT_REVIEW_API_KEY: 'review-key', BRASKIT_REVIEW_MODEL: 'review-model' },
    { ...env, BRASKIT_DRAFT_CODING_ENABLE: undefined },
    { ...env, BRASKIT_DRAFT_CODING_ENABLE: 'true' },
    { ...env, BRASKIT_DRAFT_CODING_API_KEY: ' ' },
    { ...env, BRASKIT_DRAFT_CODING_API_KEY: 'newline\nkey' },
    { ...env, BRASKIT_DRAFT_CODING_MODEL: 'https://example.invalid' },
    { ...env, BRASKIT_DRAFT_CODING_MODEL: undefined },
  ]) {
    assert.equal(createOpenAIDraftCodingProvider(value, unavailable), undefined)
  }
})

test('executes exactly two real adapter stages with no first-request fragment, exact read output and no third request', async () => {
  const bodies: Record<string, unknown>[] = []
  const provider = createOpenAIDraftCodingProvider(env, async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/responses')
    assert.equal(init?.method, 'POST')
    assert.equal(init?.redirect, 'error')
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer dedicated-test-key')
    assert.equal(new Headers(init?.headers).get('Accept'), 'application/json')
    assert.equal(new Headers(init?.headers).get('Content-Type'), 'application/json')
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    assert.equal(body.model, 'chosen-model')
    assert.equal(body.store, false)
    assert.equal(body.stream, false)
    assert.equal(body.parallel_tool_calls, false)
    assert.deepEqual(body.include, ['reasoning.encrypted_content'])
    assert.equal('previous_response_id' in body, false)
    assert.equal('conversation' in body, false)
    assert.equal('background' in body, false)
    for (const unexpected of [
      'dedicated-test-key',
      'review-only-key',
      'ambient-key',
      'never-used.example',
    ]) {
      assert.equal(String(init?.body).includes(unexpected), false)
    }
    bodies.push(body)
    return bodies.length === 1 ? read() : proposal()
  })
  assert.ok(provider)
  assert.equal(provider.id, 'openai-draft-coding')
  assert.equal(provider.transportAvailable?.(), true)
  assert.equal(bodies.length, 0)
  const { ticket, usage } = await provider.begin(begin())
  assert.deepEqual(usage, reportedRead)
  assert.equal(bodies.length, 1)
  assert.deepEqual(ticket, { kind: 'draft-coding-read-ticket' })
  assert.equal(Object.isFrozen(ticket), true)
  const first = bodies[0]!
  assert.deepEqual(first.tool_choice, { type: 'function', name: READ_APPROVED_RANGE })
  assert.deepEqual(first.tools, [
    {
      type: 'function',
      name: READ_APPROVED_RANGE,
      description:
        'Return exactly the approved selected text as a literal string, without metadata.',
      strict: true,
      parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
    },
  ])
  assert.equal(first.max_output_tokens, 1_024)
  assert.equal(JSON.stringify(first).includes('let xyz'), false)
  assert.deepEqual((first.input as unknown[])[1], { role: 'user', content: instruction })

  assert.deepEqual(await provider.propose({ ticket, signal }), {
    proposal: { oldText: selected, newText: next },
    usage: reportedProposal,
  })
  assert.equal(bodies.length, 2)
  const second = bodies[1]!
  assert.deepEqual(second.tool_choice, { type: 'function', name: PROPOSE_EXACT_EDIT })
  assert.equal(second.max_output_tokens, 4_096)
  const tools = second.tools as { name: string; strict: boolean; parameters: unknown }[]
  assert.equal(tools.length, 1)
  assert.equal(tools[0]?.name, PROPOSE_EXACT_EDIT)
  assert.equal(tools[0]?.strict, true)
  assert.deepEqual(tools[0]?.parameters, {
    type: 'object',
    properties: {
      old_text: { type: 'string', description: 'The exact approved fragment as read.' },
      new_text: { type: 'string', description: 'The literal proposed replacement.' },
    },
    required: ['old_text', 'new_text'],
    additionalProperties: false,
  })
  assert.deepEqual(second.input, [
    ...(first.input as unknown[]),
    reasoning,
    readCall,
    { type: 'function_call_output', call_id: 'call_1', output: JSON.stringify({ text: selected }) },
  ])
  await assert.rejects(provider.propose({ ticket, signal }), failure)
  assert.equal(bodies.length, 2)
})

test('cannot substitute a forged, discarded, cross-provider or concurrently consumed read ticket', async () => {
  let calls = 0
  const request: typeof fetch = async () => (++calls % 2 === 1 ? read() : proposal())
  const first = createOpenAIDraftCodingProvider(env, request)!
  const second = createOpenAIDraftCodingProvider(env, async () =>
    assert.fail('foreign ticket sent'),
  )!
  const { ticket } = await first.begin(begin())
  const forged: DraftCodingReadTicket = { ...ticket }
  await assert.rejects(first.propose({ ticket: forged, signal }), failure)
  await assert.rejects(second.propose({ ticket, signal }), failure)
  const pair = await Promise.allSettled([
    first.propose({ ticket, signal }),
    first.propose({ ticket, signal }),
  ])
  assert.equal(pair[0]?.status, 'fulfilled')
  assert.equal(pair[1]?.status, 'rejected')
  assert.equal(calls, 2)
  const { ticket: discarded } = await first.begin(begin())
  first.discard(discarded)
  first.discard(discarded)
  await assert.rejects(first.propose({ ticket: discarded, signal }), failure)
  assert.equal(calls, 3)
})

test('failed or unexpected read output cannot mint a continuation ticket', async () => {
  for (const output of [
    [makeCall(READ_APPROVED_RANGE, '{"path":"outside"}')],
    [makeCall(READ_APPROVED_RANGE, '{}[]')],
    [makeCall(PROPOSE_EXACT_EDIT, '{}')],
    [readCall, { ...readCall, id: 'another' }],
    [{ type: 'message', id: 'msg_1', content: [{ type: 'refusal', refusal: 'No' }] }],
  ]) {
    let calls = 0
    const provider = createOpenAIDraftCodingProvider(env, async () => {
      calls++
      return json(output, readUsage)
    })!
    await assert.rejects(provider.begin(begin()), failure)
    assert.equal(calls, 1)
  }
})

test('only a different valid literal for the exact previously approved text can be returned', async () => {
  for (const output of [
    [makeCall(PROPOSE_EXACT_EDIT, JSON.stringify({ old_text: 'other', new_text: next }), 2)],
    [makeCall(PROPOSE_EXACT_EDIT, JSON.stringify({ old_text: selected, new_text: selected }), 2)],
    [
      makeCall(
        PROPOSE_EXACT_EDIT,
        JSON.stringify({ old_text: selected, new_text: '\u202ehidden' }),
        2,
      ),
    ],
    [
      makeCall(
        PROPOSE_EXACT_EDIT,
        JSON.stringify({ old_text: selected, new_text: 'x'.repeat(2_001) }),
        2,
      ),
    ],
    [makeCall(PROPOSE_EXACT_EDIT, '{"old_text":"x","new_text":"y","old_text":"z"}', 2)],
    [makeCall(PROPOSE_EXACT_EDIT, proposalCall.arguments)], // Duplicate read call identity.
    [makeCall('shell', JSON.stringify({ command: 'run' }), 2)],
    [{ ...proposalCall, status: 'in_progress' }],
    [proposalCall, { ...proposalCall, id: 'fc_extra' }],
  ]) {
    let calls = 0
    const provider = createOpenAIDraftCodingProvider(env, async () =>
      ++calls === 1 ? read() : json(output, proposalUsage),
    )!
    const { ticket } = await provider.begin(begin())
    await assert.rejects(provider.propose({ ticket, signal }), failure)
    await assert.rejects(provider.propose({ ticket, signal }), failure)
    assert.equal(calls, 2)
  }
})

test('invalid consent text or an already aborted signal never sends and cancelled tickets cannot be reused', async () => {
  let calls = 0
  const provider = createOpenAIDraftCodingProvider(env, async () => {
    calls++
    return read()
  })!
  for (const input of [
    { ...begin(), approvedText: 'x'.repeat(2_001) },
    { ...begin(), approvedText: '\u200dinvisible' },
    { ...begin(), instruction: '' },
    { ...begin(), signal: AbortSignal.abort() },
  ])
    await assert.rejects(provider.begin(input), failure)
  assert.equal(calls, 0)
  const { ticket } = await provider.begin(begin())
  await assert.rejects(provider.propose({ ticket, signal: AbortSignal.abort() }), failure)
  await assert.rejects(provider.propose({ ticket, signal }), failure)
  assert.equal(calls, 1)
})

test('an aborted ignored fetch and late body cleanup keep transport leased until both settle', async () => {
  const abort = new AbortController()
  const deferred = Promise.withResolvers<Response>()
  const cleanup = Promise.withResolvers<void>()
  const cleaning = Promise.withResolvers<void>()
  let calls = 0
  let settled = false
  let transportSignal: AbortSignal | null | undefined
  const provider = createOpenAIDraftCodingProvider(env, async (_url, options) => {
    if (++calls > 1) return read()
    transportSignal = options?.signal
    return deferred.promise
  })!
  assert.equal(provider.transportAvailable?.(), true)
  const result = provider.begin({ ...begin(), signal: abort.signal })
  assert.equal(provider.transportAvailable?.(), false)
  const rejection = assert.rejects(result, failure).then(() => {
    settled = true
  })
  abort.abort()
  await assert.rejects(provider.begin(begin()), failure)
  assert.equal(transportSignal?.aborted, true)
  assert.equal(calls, 1)
  assert.equal(settled, false)
  deferred.resolve(
    new Response(
      new ReadableStream({
        cancel() {
          cleaning.resolve()
          return cleanup.promise
        },
      }),
      { headers: { 'Content-Type': 'application/json' } },
    ),
  )
  await cleaning.promise
  assert.equal(provider.transportAvailable?.(), false)
  await assert.rejects(provider.begin(begin()), failure)
  assert.equal(calls, 1)
  assert.equal(settled, false)
  cleanup.resolve()
  await rejection
  assert.equal(provider.transportAvailable?.(), true)
  assert.equal(settled, true)
  const { ticket } = await provider.begin(begin())
  assert.equal(calls, 2)
  provider.discard(ticket)
})

test('response body abort waits for cleanup and only then allows a fresh transport', async () => {
  let calls = 0
  let settled = false
  const arrived = Promise.withResolvers<void>()
  const cleaning = Promise.withResolvers<void>()
  const cleanup = Promise.withResolvers<void>()
  const controller = new AbortController()
  const provider = createOpenAIDraftCodingProvider(env, async () => {
    if (++calls > 1) return read()
    return new Response(
      new ReadableStream<Uint8Array>({
        pull() {
          arrived.resolve()
        },
        cancel() {
          cleaning.resolve()
          return cleanup.promise
        },
      }),
      { headers: { 'Content-Type': 'application/json' } },
    )
  })!
  const pending = provider.begin({ ...begin(), signal: controller.signal })
  const rejected = assert
    .rejects(
      pending,
      (error: unknown) =>
        error instanceof Error && error.message === 'Draft coding request failed.',
    )
    .then(() => {
      settled = true
    })
  await arrived.promise
  controller.abort()
  await cleaning.promise
  assert.equal(provider.transportAvailable?.(), false)
  assert.equal(settled, false)
  await assert.rejects(provider.begin(begin()), failure)
  assert.equal(calls, 1)
  cleanup.resolve()
  await rejected
  assert.equal(provider.transportAvailable?.(), true)
  const { ticket } = await provider.begin(begin())
  assert.equal(calls, 2)
  provider.discard(ticket)
})

test('cleanup rejection retires the adapter, and transport errors never leak or retry', async () => {
  let calls = 0
  const provider = createOpenAIDraftCodingProvider(env, async () => {
    calls++
    return new Response(
      new ReadableStream({
        cancel() {
          throw new Error('private cleanup failure')
        },
      }),
      { headers: { 'Content-Type': 'text/html' } },
    )
  })!
  assert.equal(provider.transportAvailable?.(), true)
  await assert.rejects(provider.begin(begin()), failure)
  assert.equal(provider.transportAvailable?.(), false)
  await assert.rejects(provider.begin(begin()), failure)
  assert.equal(provider.transportAvailable?.(), false)
  assert.equal(calls, 1)

  const bad = createOpenAIDraftCodingProvider(env, async () => {
    calls++
    throw new Error('private credential and transport details')
  })!
  await assert.rejects(
    bad.begin(begin()),
    (error: unknown) => error instanceof Error && error.message === 'Draft coding request failed.',
  )
  assert.equal(calls, 2)
})

test('explicit direct synchronous metadata is preserved only on the exact permitted call', async () => {
  const directRead = { ...readCall, caller: { type: 'direct' }, async: false, namespace: null }
  const directProposal = { ...proposalCall, caller: null, async: false }
  let calls = 0
  const provider = createOpenAIDraftCodingProvider(env, async (_url, init) => {
    calls++
    if (calls === 1) return json([directRead])
    const body = JSON.parse(String(init?.body)) as { input: unknown[] }
    assert.deepEqual(body.input[2], directRead)
    return json([directProposal])
  })!
  const { ticket } = await provider.begin(begin())
  assert.deepEqual(await provider.propose({ ticket, signal }), {
    proposal: { oldText: selected, newText: next },
    usage: unavailable,
  })
  assert.equal(calls, 2)
})

test('missing or malformed stage measurements cannot discard a valid read or proposal; no extra provider calls', async () => {
  for (const invalid of [
    undefined,
    null,
    {},
    { input_tokens: '11', output_tokens: 2 },
    { input_tokens: -1, output_tokens: 2 },
    { input_tokens: 11, output_tokens: 1.5 },
    { input_tokens: 10_000_001, output_tokens: 0 },
    { input_tokens: 11, output_tokens: 2, total_tokens: 12 },
  ]) {
    let calls = 0
    const provider = createOpenAIDraftCodingProvider(env, async () =>
      ++calls === 1 ? json([readCall], invalid) : json([proposalCall], invalid),
    )!
    const { ticket, usage } = await provider.begin(begin())
    assert.deepEqual(usage, unavailable)
    assert.deepEqual(await provider.propose({ ticket, signal }), {
      proposal: { oldText: selected, newText: next },
      usage: unavailable,
    })
    assert.equal(calls, 2)
  }
})

test('a reported zero is distinct from unavailable, and breakdown counts are not added', async () => {
  let calls = 0
  const provider = createOpenAIDraftCodingProvider(env, async () =>
    ++calls === 1
      ? json([readCall], { input_tokens: 0, output_tokens: 0, total_tokens: 0 })
      : json([proposalCall], {
          input_tokens: 100,
          output_tokens: 20,
          total_tokens: 120,
          input_tokens_details: { cached_tokens: 90 },
          output_tokens_details: { reasoning_tokens: 18 },
        }),
  )!
  const { ticket, usage } = await provider.begin(begin())
  assert.deepEqual(usage, { kind: 'reported', inputTokens: 0, outputTokens: 0 })
  assert.deepEqual((await provider.propose({ ticket, signal })).usage, {
    kind: 'reported',
    inputTokens: 100,
    outputTokens: 20,
  })
  assert.equal(calls, 2)
})

test('distinct adapter instances have genuinely independent transport leases and read tickets', async () => {
  const firstGate = Promise.withResolvers<Response>()
  const secondGate = Promise.withResolvers<Response>()
  const calls = [0, 0]
  const a = createOpenAIDraftCodingProvider(env, async () => {
    calls[0]!++
    return firstGate.promise
  })!
  const b = createOpenAIDraftCodingProvider(env, async () => {
    calls[1]!++
    return secondGate.promise
  })!
  assert.notEqual(a, b)
  const one = a.begin(begin())
  const two = b.begin(begin())
  assert.deepEqual(calls, [1, 1])
  assert.equal(a.transportAvailable?.(), false)
  assert.equal(b.transportAvailable?.(), false)
  firstGate.resolve(read())
  const first = await one
  assert.equal(a.transportAvailable?.(), true)
  assert.equal(b.transportAvailable?.(), false)
  secondGate.resolve(read())
  const second = await two
  assert.notEqual(first.ticket, second.ticket)
  assert.equal(b.transportAvailable?.(), true)
  await assert.rejects(a.propose({ ticket: second.ticket, signal }), failure)
  await assert.rejects(b.propose({ ticket: first.ticket, signal }), failure)
  assert.deepEqual(calls, [1, 1])
  a.discard(first.ticket)
  b.discard(second.ticket)
})
