import type { AgentProvider } from './provider.ts'

const endpoint = 'https://api.openai.com/v1/responses'
const timeoutMs = 90_000
const maxResponseBytes = 512_000
const maxOutputTokens = 2_048
const maxTextUnits = 200_000

function failure() {
  return new Error('Review request failed.')
}

type ReviewEnvironment = Readonly<Record<string, string | undefined>>

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function answer(value: unknown): string {
  if (!object(value) || value.status !== 'completed' || !Array.isArray(value.output))
    throw failure()
  const parts: string[] = []
  for (const item of value.output) {
    // Reasoning metadata is not user-visible output. No tool calls or other item types
    // are accepted, and neither raw response objects nor errors reach the transcript.
    if (object(item) && item.type === 'reasoning') continue
    if (
      !object(item) ||
      item.type !== 'message' ||
      item.role !== 'assistant' ||
      !Array.isArray(item.content)
    )
      throw failure()
    for (const part of item.content) {
      if (!object(part) || part.type !== 'output_text' || typeof part.text !== 'string')
        throw failure()
      parts.push(part.text)
    }
  }
  const text = parts.join('\n')
  if (!text.trim() || text.length > maxTextUnits) throw failure()
  return text
}

async function readBounded(response: Response, signal: AbortSignal): Promise<unknown> {
  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => {})
    throw failure()
  }
  const reader = response.body.getReader()
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let bytes = 0
    let text = ''
    for (;;) {
      signal.throwIfAborted()
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > maxResponseBytes) throw failure()
      text += decoder.decode(chunk.value, { stream: true })
    }
    signal.throwIfAborted()
    return JSON.parse(text + decoder.decode())
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export function createOpenAIReviewProvider(
  env: ReviewEnvironment,
  request: typeof fetch = fetch,
): AgentProvider | undefined {
  const key = env.BRASKIT_REVIEW_API_KEY?.trim()
  const model = env.BRASKIT_REVIEW_MODEL?.trim()
  if (!key || !model || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/.test(model)) return undefined

  return {
    id: 'openai-review',
    async run({ text, signal: cancelled }) {
      const signal = AbortSignal.any([cancelled, AbortSignal.timeout(timeoutMs)])
      try {
        signal.throwIfAborted()
        const response = await request(endpoint, {
          method: 'POST',
          redirect: 'error',
          signal,
          headers: {
            Authorization: 'Bearer ' + key,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model,
            input: text,
            store: false,
            tool_choice: 'none',
            max_output_tokens: maxOutputTokens,
          }),
        })
        signal.throwIfAborted()
        return answer(await readBounded(response, signal))
      } catch {
        // Do not surface fetch errors, upstream bodies, the prompt, or credentials.
        throw failure()
      }
    },
  }
}
