import assert from 'node:assert/strict'
import { test } from 'vitest'
import { createOpenAIReviewProvider } from './openai-review-provider.ts'
import type { AgentTurn } from './provider.ts'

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

const reply = () =>
  Response.json({
    status: 'completed',
    output: [
      { type: 'reasoning', summary: [] },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Review' }] },
    ],
  })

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

test('makes one fixed, tool-free request with only the submitted text as input', async () => {
  const calls: { url: unknown; init: RequestInit | undefined }[] = []
  const provider = createOpenAIReviewProvider(env, async (url, init) => {
    calls.push({ url, init })
    return reply()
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
  assert.deepEqual(JSON.parse(String(init?.body)), {
    model: 'chosen-model',
    input: 'Explicit review prompt',
    store: false,
    tool_choice: 'none',
    max_output_tokens: 2_048,
  })
})

test('rejects redirect responses, provider errors and non-text output without exposing them', async () => {
  const replies: (() => Response)[] = [
    () => Response.redirect('https://not-used.example', 302),
    () => new Response('private upstream failure', { status: 401 }),
    () => new Response('malformed private response'),
    () => Response.json({ status: 'incomplete', output: [] }),
    () => Response.json({ status: 'completed', output: [{ type: 'function_call' }] }),
  ]
  for (const make of replies) {
    const provider = createOpenAIReviewProvider(env, async () => make())!
    await assert.rejects(provider.run(turn()), { message: 'Review request failed.' })
  }
})

test('cancels reading an oversized response', async () => {
  let cancelled = false
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(512_001))
    },
    cancel() {
      cancelled = true
    },
  })
  const provider = createOpenAIReviewProvider(env, async () => new Response(body))!
  await assert.rejects(provider.run(turn()), { message: 'Review request failed.' })
  assert.equal(cancelled, true)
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
  const pending = provider.run(turn(controller.signal))
  controller.abort()
  await assert.rejects(pending, { message: 'Review request failed.' })
  await assert.rejects(provider.run(turn(controller.signal)), { message: 'Review request failed.' })
  assert.equal(calls, 1)
})
