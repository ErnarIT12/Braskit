import type { AgentProvider } from './provider.ts'
import { failure, maxTextUnits, readReviewStream, record } from './review-stream.ts'
import { readReviewTokenReport } from './review-token-report.ts'

const endpoint = 'https://api.openai.com/v1/responses'
const timeoutMs = 90_000
const maxOutputTokens = 2_048

type ReviewEnvironment = Readonly<Record<string, string | undefined>>

function answer(value: unknown): string {
  if (!record(value) || value.status !== 'completed' || !Array.isArray(value.output))
    throw failure()
  const parts: string[] = []
  for (const item of value.output) {
    // Reasoning metadata is not user-visible output. No tool calls or other item types
    // are accepted, and neither raw response objects nor errors reach the transcript.
    if (record(item) && item.type === 'reasoning') continue
    if (
      !record(item) ||
      item.type !== 'message' ||
      item.role !== 'assistant' ||
      !Array.isArray(item.content)
    )
      throw failure()
    for (const part of item.content) {
      if (
        !record(part) ||
        part.type !== 'output_text' ||
        typeof part.text !== 'string' ||
        !part.text.isWellFormed()
      )
        throw failure()
      parts.push(part.text)
    }
  }
  const text = parts.join('\n')
  if (!text.trim() || text.length > maxTextUnits) throw failure()
  return text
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
    async run({ text, signal: cancelled, onTextDelta, onReviewTokenReport }) {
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
            Accept: 'text/event-stream',
          },
          body: JSON.stringify({
            model,
            input: text,
            store: false,
            stream: true,
            tool_choice: 'none',
            max_output_tokens: maxOutputTokens,
          }),
        })
        signal.throwIfAborted()
        const final = await readReviewStream(response, signal, onTextDelta)
        signal.throwIfAborted()
        const reply = answer(final)
        signal.throwIfAborted()
        if (onReviewTokenReport) {
          try {
            // Observer failures must neither replace the reply nor surface diagnostics.
            void Promise.resolve(onReviewTokenReport(readReviewTokenReport(final))).catch(() => {})
          } catch {
            // A synchronous observer can fail before returning a promise.
          }
        }
        return reply
      } catch {
        // Do not surface fetch errors, upstream bodies, the prompt, or credentials.
        throw failure()
      }
    },
  }
}
