export const maxTextUnits = 200_000
const maxResponseBytes = 512_000
const maxFrameUnits = 384_000
const maxFrames = 8_192
const maxChunks = 32_768
const maxParts = 64

export function failure() {
  return new Error('Review request failed.')
}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256
}

function validIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < maxParts
}

type OutputItem = { id: string; type: 'message' | 'reasoning'; parts: Set<number>; done: boolean }
const reasoningEvents = new Set([
  'response.reasoning_summary_part.added',
  'response.reasoning_summary_part.done',
  'response.reasoning_summary_text.delta',
  'response.reasoning_summary_text.done',
  'response.reasoning_text.delta',
  'response.reasoning_text.done',
])

function reviewEvents(onTextDelta?: (text: string) => void) {
  let responseId: string | undefined
  let sequence = -1
  let textUnits = 0
  let lastPart = ''
  const items = new Map<number, OutputItem>()

  return (data: unknown, event: string | undefined): Record<string, unknown> | undefined => {
    if (
      !record(data) ||
      typeof data.type !== 'string' ||
      (event !== undefined && data.type !== event) ||
      typeof data.sequence_number !== 'number' ||
      !Number.isSafeInteger(data.sequence_number) ||
      data.sequence_number <= sequence
    )
      throw failure()
    sequence = data.sequence_number

    if (data.type === 'response.created') {
      if (responseId || !record(data.response) || !validId(data.response.id)) throw failure()
      responseId = data.response.id
      return
    }
    if (!responseId) throw failure()

    if (data.type === 'response.in_progress' || data.type === 'response.completed') {
      if (!record(data.response) || data.response.id !== responseId) throw failure()
      if (data.type === 'response.in_progress') return
      const { status, output } = data.response
      if (status !== 'completed' || !Array.isArray(output) || output.length !== items.size)
        throw failure()
      for (const [index, observed] of items) {
        const final = output[index] as unknown
        if (
          !observed.done ||
          observed.parts.size ||
          !record(final) ||
          final.id !== observed.id ||
          final.type !== observed.type
        )
          throw failure()
      }
      return data.response
    }

    // Failures, refusals, unsupported tool events and unknown events are not text.
    if (!validIndex(data.output_index)) throw failure()
    const index = data.output_index
    const item = items.get(index)
    if (data.type === 'response.output_item.added' || data.type === 'response.output_item.done') {
      const value = data.item
      if (
        !record(value) ||
        !validId(value.id) ||
        (value.type !== 'message' && value.type !== 'reasoning') ||
        (value.type === 'message' && value.role !== 'assistant')
      )
        throw failure()
      if (data.type === 'response.output_item.done') {
        if (
          !item ||
          item.done ||
          item.parts.size ||
          item.id !== value.id ||
          item.type !== value.type
        )
          throw failure()
        item.done = true
      } else {
        if (item || [...items.values()].some(({ id }) => id === value.id)) throw failure()
        items.set(index, { id: value.id, type: value.type, parts: new Set(), done: false })
      }
      return
    }

    if (!item || item.done || data.item_id !== item.id) throw failure()
    if (item.type === 'reasoning' && reasoningEvents.has(data.type)) return
    if (item.type !== 'message' || !validIndex(data.content_index)) throw failure()

    const part = data.content_index
    switch (data.type) {
      case 'response.content_part.added':
      case 'response.content_part.done':
        if (!record(data.part) || data.part.type !== 'output_text') throw failure()
        if (data.type === 'response.content_part.added') {
          if (item.parts.has(part)) throw failure()
          item.parts.add(part)
        } else if (!item.parts.delete(part)) throw failure()
        return
      case 'response.output_text.done':
      case 'response.output_text.annotation.added':
        if (!item.parts.has(part)) throw failure()
        return
      case 'response.output_text.delta': {
        if (!item.parts.has(part) || typeof data.delta !== 'string' || !data.delta.isWellFormed())
          throw failure()
        if (!data.delta) return
        const key = index + ':' + part
        const delta = lastPart && lastPart !== key ? '\n' + data.delta : data.delta
        lastPart = key
        textUnits += delta.length
        if (textUnits > maxTextUnits) throw failure()
        onTextDelta?.(delta)
        return
      }
      default:
        throw failure()
    }
  }
}

export async function readReviewStream(
  response: Response,
  signal: AbortSignal,
  onTextDelta?: (text: string) => void,
): Promise<Record<string, unknown>> {
  const mediaType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
  if (!response.ok || !response.body || mediaType !== 'text/event-stream') {
    void response.body?.cancel().catch(() => {})
    throw failure()
  }

  const reader = response.body.getReader()
  const cancel = () => void reader.cancel().catch(() => {})
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const consume = reviewEvents(onTextDelta)
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let bytes = 0
    let chunks = 0
    let frames = 0
    let frameUnits = 0
    let skipLf = false
    let lineParts: string[] = []
    let event: string | undefined
    let dataLines: string[] = []

    function appendLinePart(part: string) {
      frameUnits += part.length
      if (frameUnits > maxFrameUnits) throw failure()
      if (part) lineParts.push(part)
    }

    function endLine(): Record<string, unknown> | undefined {
      if (++frameUnits > maxFrameUnits) throw failure()
      const line = lineParts.join('')
      lineParts = []
      if (!line) {
        let complete: Record<string, unknown> | undefined
        if (dataLines.length) {
          if (++frames > maxFrames) throw failure()
          complete = consume(JSON.parse(dataLines.join('\n')) as unknown, event)
        }
        frameUnits = 0
        event = undefined
        dataLines = []
        return complete
      }
      if (line.startsWith('event:')) {
        if (event !== undefined) throw failure()
        event = line.slice(6).replace(/^ /, '')
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).replace(/^ /, ''))
      }
    }

    for (;;) {
      signal.throwIfAborted()
      const chunk = await reader.read()
      signal.throwIfAborted()
      if (chunk.done) {
        decoder.decode()
        throw failure()
      }
      bytes += chunk.value.byteLength
      if (++chunks > maxChunks || bytes > maxResponseBytes) throw failure()
      const text = decoder.decode(chunk.value, { stream: true })
      let start = 0
      for (let i = 0; i < text.length; i++) {
        const current = text[i]
        if (skipLf) {
          skipLf = false
          if (current === '\n') {
            start = i + 1
            continue
          }
        }
        if (current !== '\n' && current !== '\r') continue
        appendLinePart(text.slice(start, i))
        start = i + 1
        skipLf = current === '\r'
        const complete = endLine()
        if (complete) return complete
      }
      appendLinePart(text.slice(start))
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}
