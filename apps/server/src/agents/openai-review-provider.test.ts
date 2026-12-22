import assert from 'node:assert/strict'
import { test } from 'vitest'
import { createOpenAIReviewProvider } from './openai-review-provider.ts'
import type { AgentTurn } from './provider.ts'
import type { ReviewTokenReport } from './review-token-report.ts'

const env = {
  BRASKIT_REVIEW_API_KEY: 'dedicated-key',
  BRASKIT_REVIEW_MODEL: 'chosen-model',
  OPENAI_API_KEY: 'ambient-key',
  OPENAI_BASE_URL: 'https://not-used.example',
}

function turn(signal = new AbortController().signal): AgentTurn {
  return {
    signal,
    text: 'Explicit review prompt',
    cwd: '/not-exported/project',
    messageId: 'local-message',
    sessionId: 'local-session',
    turnId: 'local-turn',
  }
}

const responseId = 'resp_test'
const item = { id: 'msg_test', type: 'message', role: 'assistant' }
const itemRef = { item_id: item.id, output_index: 0, content_index: 0 }
const part = { type: 'output_text', text: 'Review' }
const start = [
  { type: 'response.created', response: { id: responseId } },
  { type: 'response.in_progress', response: { id: responseId } },
  { type: 'response.output_item.added', output_index: 0, item },
  { type: 'response.content_part.added', ...itemRef, part: { ...part, text: '' } },
]
const delta = (value: string) => ({ type: 'response.output_text.delta', ...itemRef, delta: value })
const finished = (text: string) => [
  { type: 'response.output_text.done', ...itemRef, text },
  { type: 'response.content_part.done', ...itemRef, part: { ...part, text } },
  {
    type: 'response.output_item.done',
    output_index: 0,
    item: { ...item, content: [{ ...part, text }] },
  },
]
const done = finished(part.text)
const completed = (overrides = {}) => ({
  type: 'response.completed',
  response: {
    id: responseId,
    status: 'completed',
    output: [{ ...item, content: [part] }],
    ...overrides,
  },
})
const eventStream = { 'Content-Type': 'text/event-stream; charset=utf-8' }
const encode = new TextEncoder()
function events(
  entries: ReadonlyArray<{ type: string } & Record<string, unknown>>,
  from = 0,
  newline = '\r\n',
) {
  return entries
    .map((event, index) =>
      [
        'event: ' + event.type,
        'data: ' + JSON.stringify({ sequence_number: from + index, ...event }),
        '',
        '',
      ].join(newline),
    )
    .join('')
}
function sse(body: ConstructorParameters<typeof Response>[0]) {
  return new Response(body, { headers: eventStream })
}

test('does not fall back to ambient credentials or register without both explicit settings', () => {
  const denied: typeof fetch = async () => {
    assert.fail('missing settings must not submit a request')
  }
  for (const settings of [
    { OPENAI_API_KEY: 'ambient-key' },
    { OPENAI_API_KEY: 'ambient-key', BRASKIT_REVIEW_MODEL: 'chosen-model' },
    { ...env, BRASKIT_REVIEW_MODEL: '  ' },
    { ...env, BRASKIT_REVIEW_MODEL: 'https://wrong.example' },
  ])
    assert.equal(createOpenAIReviewProvider(settings, denied), undefined)
})

test('makes one fixed, tool-free streaming request with only the submitted text as input', async () => {
  const calls: { url: unknown; init: RequestInit | undefined }[] = []
  const provider = createOpenAIReviewProvider(env, async (url, init) => {
    calls.push({ url, init })
    return sse(events([...start, delta('Review'), ...done, completed()]))
  })
  assert.ok(provider)
  assert.equal(provider.id, 'openai-review')
  assert.equal(calls.length, 0)
  assert.equal(await provider.run(turn()), 'Review')
  assert.equal(calls.length, 1)
  const { url, init } = calls[0]!
  assert.equal(url, 'https://api.openai.com/v1/responses')
  assert.equal(init?.method, 'POST')
  assert.equal(init?.redirect, 'error')
  assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer dedicated-key')
  assert.equal(new Headers(init?.headers).get('Accept'), 'text/event-stream')
  assert.deepEqual(JSON.parse(String(init?.body)), {
    model: 'chosen-model',
    input: 'Explicit review prompt',
    store: false,
    stream: true,
    tool_choice: 'none',
    max_output_tokens: 2_048,
  })
})

test('delivers provisional text before completion over split SSE frames and UTF-8 chunks', async () => {
  let stream!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      stream = controller
    },
  })
  const seen = Promise.withResolvers<void>()
  const preview: string[] = []
  const reports: ReviewTokenReport[] = []
  let settled = false
  const provider = createOpenAIReviewProvider(env, async () => sse(body))!
  const running = provider
    .run({
      ...turn(),
      onTextDelta(text) {
        preview.push(text)
        seen.resolve()
      },
      onReviewTokenReport: (report) => reports.push(report),
    })
    .finally(() => {
      settled = true
    })
  const first = encode.encode(
    ': heartbeat\r\n\r\n' +
      events([...start, { ...delta('Ré'), usage: { input_tokens: 999, output_tokens: 999 } }]),
  )
  // Each byte is separate, including the UTF-8 code point and CRLF boundaries.
  for (const byte of first) stream.enqueue(Uint8Array.of(byte))
  await seen.promise
  assert.deepEqual(preview, ['Ré'])
  assert.equal(settled, false)
  assert.deepEqual(reports, [])
  const final = completed({
    output: [{ ...item, content: [{ ...part, text: 'Réview' }] }],
    usage: { input_tokens: 21, output_tokens: 7 },
  })
  stream.enqueue(
    encode.encode(events([delta('view'), ...finished('Réview'), final], start.length + 1, '\n')),
  )
  stream.close()
  assert.equal(await running, 'Réview')
  assert.deepEqual(preview, ['Ré', 'view'])
  assert.deepEqual(reports, [{ kind: 'reported', inputTokens: 21, outputTokens: 7 }])
})

test('reasoning can precede a review but never reaches its preview', async () => {
  const reasoning = { type: 'reasoning', id: 'reasoning_test', summary: [] }
  const assistantEvents = [...start.slice(2), delta('Review'), ...done].map((event) => ({
    ...event,
    output_index: 1,
  }))
  const provider = createOpenAIReviewProvider(env, async () =>
    sse(
      events([
        ...start.slice(0, 2),
        { type: 'response.output_item.added', item: reasoning, output_index: 0 },
        {
          type: 'response.reasoning_summary_text.delta',
          item_id: reasoning.id,
          output_index: 0,
          delta: 'must remain hidden',
        },
        { type: 'response.output_item.done', item: reasoning, output_index: 0 },
        ...assistantEvents,
        completed({ output: [reasoning, { ...item, content: [part] }] }),
      ]),
    ),
  )!
  const preview: string[] = []
  assert.equal(
    await provider.run({ ...turn(), onTextDelta: (text) => preview.push(text) }),
    'Review',
  )
  assert.deepEqual(preview, ['Review'])

  const reordered = createOpenAIReviewProvider(env, async () =>
    sse(
      events([
        ...start.slice(0, 2),
        { type: 'response.output_item.added', item: reasoning, output_index: 0 },
        { type: 'response.output_item.done', item: reasoning, output_index: 0 },
        ...assistantEvents,
        completed({ output: [{ ...item, content: [part] }, reasoning] }),
      ]),
    ),
  )!
  await assert.rejects(reordered.run(turn()), { message: 'Review request failed.' })
})

test('uses canonical completed text rather than treating the preview as final', async () => {
  const canonical = 'Canonical review'
  const provider = createOpenAIReviewProvider(env, async () =>
    sse(
      events([
        ...start,
        delta('Preview'),
        ...finished(canonical),
        completed({ output: [{ ...item, content: [{ ...part, text: canonical }] }] }),
      ]),
    ),
  )!
  const preview: string[] = []
  assert.equal(
    await provider.run({ ...turn(), onTextDelta: (text) => preview.push(text) }),
    canonical,
  )
  assert.deepEqual(preview, ['Preview'])
})

test('rejects redirects, malformed/truncated streams, wrong provenance, and unsuccessful terminal responses', async () => {
  const replies: (() => Response)[] = [
    () => Response.redirect('https://not-used.example', 302),
    () => new Response('private upstream failure', { status: 401 }),
    () => Response.json({ status: 'completed', output: [part] }),
    () => sse('data: {not JSON}\n\n'),
    () => sse(events([...start, delta('partial'), ...done])),
    () => sse(events([...start, delta('partial'), ...done, completed()]).slice(0, -4)),
    () => sse(events([...start, { ...delta('wrong item'), item_id: 'another-item' }])),
    () => sse(events([...start, { ...delta('wrong part'), content_index: 1 }])),
    () =>
      sse(
        events([
          ...start,
          {
            type: 'response.output_item.added',
            output_index: 1,
            item: { type: 'function_call', id: 'unexpected-tool' },
          },
        ]),
      ),
    () =>
      sse(
        events([...start, delta('wrong envelope')]).replace(
          'event: response.output_text.delta',
          'event: response.output_text.done',
        ),
      ),
    () => sse(events([...start, { ...delta('wrong sequence'), sequence_number: 0 }])),
    () =>
      sse(
        events([
          ...start,
          delta('partial'),
          { type: 'response.failed', response: { error: 'private' } },
        ]),
      ),
    () => sse(events([...start, delta('partial'), { type: 'response.incomplete' }])),
    () => sse(events([...start, delta('partial'), { type: 'error', message: 'private' }])),
    () => sse(events([...start, ...done, completed({ id: 'unexpected-response' })])),
    () => sse(events([...start, delta('partial'), completed()])),
    () => sse(events([...start, delta('partial'), done[2]!, completed()])),
    () => sse(events([...start, ...done.slice(0, 2), completed()])),
    () =>
      sse(
        events([
          ...start,
          ...done,
          completed({ output: [{ ...item, id: 'different-item', content: [part] }] }),
        ]),
      ),
    () => sse(events([...start, ...done, completed({ output: [{ ...item, type: 'reasoning' }] })])),
    () => sse(events([...start, ...done, completed({ status: 'incomplete' })])),
    () => sse(events([...start, ...done, completed({ output: [{ type: 'function_call' }] })])),
  ]
  for (const make of replies) {
    const provider = createOpenAIReviewProvider(env, async () => make())!
    const text: string[] = []
    const reports: ReviewTokenReport[] = []
    await assert.rejects(
      provider.run({
        ...turn(),
        onTextDelta: (value) => text.push(value),
        onReviewTokenReport: (report) => reports.push(report),
      }),
      { message: 'Review request failed.' },
    )
    assert.ok(text.every((value) => value === 'partial'))
    assert.deepEqual(reports, [])
  }
})

test('bounds response bytes, frame size and total provisional text', async () => {
  for (const data of [
    new Uint8Array(512_001),
    encode.encode('data: ' + 'x'.repeat(384_001)),
    encode.encode(events([...start, delta('x'.repeat(190_000)), delta('x'.repeat(10_001))])),
  ]) {
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(data)
      },
      cancel() {
        cancelled = true
      },
    })
    const provider = createOpenAIReviewProvider(env, async () => sse(body))!
    await assert.rejects(provider.run(turn()), { message: 'Review request failed.' })
    assert.equal(cancelled, true)
  }
})

test('cancels a stalled body and never finalizes already displayed text', async () => {
  const controller = new AbortController()
  let cancelled = false
  const emitted = Promise.withResolvers<void>()
  const body = new ReadableStream<Uint8Array>({
    start(stream) {
      stream.enqueue(encode.encode(events([...start, delta('temporary')])))
    },
    cancel() {
      cancelled = true
    },
  })
  const provider = createOpenAIReviewProvider(env, async () => sse(body))!
  const reports: ReviewTokenReport[] = []
  const running = provider.run({
    ...turn(controller.signal),
    onTextDelta: () => emitted.resolve(),
    onReviewTokenReport: (report) => reports.push(report),
  })
  await emitted.promise
  controller.abort()
  await assert.rejects(running, { message: 'Review request failed.' })
  assert.equal(cancelled, true)
  assert.deepEqual(reports, [])
})

test('refuses an already cancelled task and propagates cancellation to an in-flight fetch', async () => {
  const controller = new AbortController()
  let calls = 0
  const provider = createOpenAIReviewProvider(
    env,
    async (_url, init) =>
      new Promise((_, reject) => {
        calls++
        init?.signal?.addEventListener('abort', () => reject(new Error('private cause')))
      }),
  )!
  const reports: ReviewTokenReport[] = []
  const input = {
    ...turn(controller.signal),
    onReviewTokenReport: (report: ReviewTokenReport) => reports.push(report),
  }
  const pending = provider.run(input)
  controller.abort()
  await assert.rejects(pending, { message: 'Review request failed.' })
  await assert.rejects(provider.run(input), { message: 'Review request failed.' })
  assert.equal(calls, 1)
  assert.deepEqual(reports, [])
})

test('reports only the first canonical response counts once, without copying metadata or totals', async () => {
  const final = completed({
    usage: {
      input_tokens: 0,
      output_tokens: 9,
      total_tokens: 999,
      input_tokens_details: { cached_tokens: 17 },
      response_id: 'fixture-private-id',
    },
  })
  const trailing = completed({ usage: { input_tokens: 888, output_tokens: 888 } })
  const provider = createOpenAIReviewProvider(env, async () =>
    sse(events([...start, ...done, final, trailing])),
  )!
  const reports: ReviewTokenReport[] = []
  assert.equal(
    await provider.run({
      ...turn(),
      onReviewTokenReport: (report) => reports.push(report),
    }),
    'Review',
  )
  assert.deepEqual(reports, [{ kind: 'reported', inputTokens: 0, outputTokens: 9 }])
})

test.each([
  [{}, 'missing'],
  [{ usage: null }, 'null'],
  [{ usage: { input_tokens: 20, output_tokens: -1 } }, 'malformed'],
  [{ usage: { input_tokens: 20 } }, 'malformed'],
])('keeps a valid reply when usage is %j (%s)', async (overrides, kind) => {
  const provider = createOpenAIReviewProvider(env, async () =>
    sse(events([...start, ...done, completed(overrides)])),
  )!
  const reports: ReviewTokenReport[] = []
  assert.equal(
    await provider.run({
      ...turn(),
      onReviewTokenReport: (report) => reports.push(report),
    }),
    'Review',
  )
  assert.deepEqual(reports, [{ kind }])
})

test('does not report even valid usage when the canonical answer itself is unusable', async () => {
  const provider = createOpenAIReviewProvider(env, async () =>
    sse(
      events([
        ...start,
        ...finished(' '),
        completed({
          output: [{ ...item, content: [{ ...part, text: ' ' }] }],
          usage: { input_tokens: 20, output_tokens: 1 },
        }),
      ]),
    ),
  )!
  const reports: ReviewTokenReport[] = []
  await assert.rejects(
    provider.run({
      ...turn(),
      onReviewTokenReport: (report) => reports.push(report),
    }),
    { message: 'Review request failed.' },
  )
  assert.deepEqual(reports, [])
})

test('rechecks cancellation even when the terminal frame was valid', async () => {
  const controller = new AbortController()
  const final = completed({ usage: { input_tokens: 20, output_tokens: 2 } })
  const body = new ReadableStream<Uint8Array>({
    start(stream) {
      stream.enqueue(encode.encode(events([...start, ...done, final])))
    },
    cancel() {
      // The reader's final cleanup is the last chance to abort before the adapter uses the result.
      controller.abort()
    },
  })
  const provider = createOpenAIReviewProvider(env, async () => sse(body))!
  const reports: ReviewTokenReport[] = []
  await assert.rejects(
    provider.run({
      ...turn(controller.signal),
      onReviewTokenReport: (report) => reports.push(report),
    }),
    { message: 'Review request failed.' },
  )
  assert.equal(controller.signal.aborted, true)
  assert.deepEqual(reports, [])
})

test('never lets a throwing, rejecting, or pending observer change the reply', async () => {
  const final = completed({ usage: { input_tokens: 8, output_tokens: 2 } })
  const provider = createOpenAIReviewProvider(env, async () =>
    sse(events([...start, ...done, final])),
  )!
  const pending = Promise.withResolvers<void>()
  const reports: ReviewTokenReport[] = []
  for (const observer of [
    () => {
      throw new Error('synthetic observer error')
    },
    async () => {
      throw new Error('synthetic rejected observer')
    },
    () => pending.promise,
  ]) {
    assert.equal(
      await provider.run({
        ...turn(),
        onReviewTokenReport(report) {
          reports.push(report)
          return observer()
        },
      }),
      'Review',
    )
  }
  pending.resolve()
  assert.deepEqual(reports, Array(3).fill({ kind: 'reported', inputTokens: 8, outputTokens: 2 }))
})
