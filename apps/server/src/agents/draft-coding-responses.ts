const maxResponseBytes = 256 * 1024
const maxChunks = 8_192
const maxArgumentsUnits = 32_000
const maxReasoningItems = 4
const maxReasoningUnits = 96_000

export const READ_APPROVED_RANGE = 'read_approved_range'
export const PROPOSE_EXACT_EDIT = 'propose_exact_edit'
type ToolName = typeof READ_APPROVED_RANGE | typeof PROPOSE_EXACT_EDIT

export function draftCodingFailure() {
  return new Error('Draft coding request failed.')
}

export type DraftCodingFunctionCall = {
  id: string
  type: 'function_call'
  call_id: string
  name: ToolName
  arguments: string
  status?: 'completed'
  async?: false
  caller?: { type: 'direct' } | null
  namespace?: null
}
type ReasoningItem = {
  id: string
  type: 'reasoning'
  summary: { type: 'summary_text'; text: string }[]
  encrypted_content: string
  status?: 'completed'
}

export type DraftCodingOutput = {
  items: (DraftCodingFunctionCall | ReasoningItem)[]
  call: DraftCodingFunctionCall
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function only(value: Record<string, unknown>, names: readonly string[]): boolean {
  return Object.keys(value).every((name) => names.includes(name))
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,256}$/.test(value)
}

function completed(value: unknown): value is 'completed' | undefined {
  return value === undefined || value === 'completed'
}

function directCaller(value: unknown): value is { type: 'direct' } | null | undefined {
  return (
    value === undefined ||
    value === null ||
    (record(value) && only(value, ['type']) && value.type === 'direct')
  )
}

function readReasoning(item: Record<string, unknown>): ReasoningItem {
  if (
    !only(item, ['id', 'type', 'summary', 'encrypted_content', 'status']) ||
    !validId(item.id) ||
    !completed(item.status) ||
    typeof item.encrypted_content !== 'string' ||
    item.encrypted_content.length > maxReasoningUnits ||
    !/^[a-zA-Z0-9_+/=-]+$/.test(item.encrypted_content) ||
    !Array.isArray(item.summary) ||
    item.summary.length > 8
  )
    throw draftCodingFailure()
  let units = item.encrypted_content.length
  const summary: ReasoningItem['summary'] = []
  for (const part of item.summary as unknown[]) {
    if (
      !record(part) ||
      !only(part, ['type', 'text']) ||
      part.type !== 'summary_text' ||
      typeof part.text !== 'string' ||
      !part.text.isWellFormed() ||
      part.text.includes('\0')
    )
      throw draftCodingFailure()
    units += part.text.length
    if (units > maxReasoningUnits) throw draftCodingFailure()
    summary.push({ type: 'summary_text', text: part.text })
  }
  return {
    id: item.id,
    type: 'reasoning',
    summary,
    encrypted_content: item.encrypted_content,
    ...(item.status === undefined ? {} : { status: item.status }),
  }
}

// Upstream may return bounded encrypted reasoning for stateless continuation. Never
// expose it to RPC, logs, UI or storage; only replay the validated item to the same API.
export function parseDraftCodingOutput(value: unknown, expected: ToolName): DraftCodingOutput {
  if (
    !record(value) ||
    value.status !== 'completed' ||
    (value.error !== undefined && value.error !== null) ||
    (value.incomplete_details !== undefined && value.incomplete_details !== null) ||
    !Array.isArray(value.output) ||
    value.output.length < 1 ||
    value.output.length > maxReasoningItems + 1
  )
    throw draftCodingFailure()
  const items: DraftCodingOutput['items'] = []
  const ids = new Set<string>()
  let call: DraftCodingFunctionCall | undefined
  let reasoningUnits = 0
  for (const item of value.output as unknown[]) {
    if (!record(item) || !validId(item.id) || ids.has(item.id) || call) throw draftCodingFailure()
    ids.add(item.id)
    if (item.type === 'reasoning') {
      const reasoning = readReasoning(item)
      reasoningUnits += reasoning.encrypted_content.length
      for (const summary of reasoning.summary) reasoningUnits += summary.text.length
      if (reasoningUnits > maxReasoningUnits) throw draftCodingFailure()
      items.push(reasoning)
    } else if (
      item.type === 'function_call' &&
      only(item, [
        'id',
        'type',
        'call_id',
        'name',
        'arguments',
        'status',
        'async',
        'caller',
        'namespace',
      ]) &&
      validId(item.call_id) &&
      (item.async === undefined || item.async === false) &&
      directCaller(item.caller) &&
      (item.namespace === undefined || item.namespace === null) &&
      item.name === expected &&
      completed(item.status) &&
      typeof item.arguments === 'string' &&
      item.arguments.length <= maxArgumentsUnits &&
      item.arguments.isWellFormed()
    ) {
      call = {
        id: item.id,
        type: 'function_call',
        call_id: item.call_id,
        name: expected,
        arguments: item.arguments,
        ...(item.status === undefined ? {} : { status: item.status }),
        ...(item.async === undefined ? {} : { async: false as const }),
        ...(item.caller === undefined
          ? {}
          : { caller: item.caller === null ? null : { type: 'direct' as const } }),
        ...(item.namespace === undefined ? {} : { namespace: null }),
      }
      items.push(call)
    } else throw draftCodingFailure()
  }
  if (!call) throw draftCodingFailure()
  return { items, call }
}

// These two tools only accept flat JSON objects of literal strings. A dedicated parser
// rejects duplicate keys (JSON.parse alone would silently overwrite them), missing and
// extra properties, booleans, numbers, arrays, nested objects and trailing input.
export function parseLiteralArguments(
  raw: string,
  names: readonly string[],
): Record<string, string> {
  if (raw.length > maxArgumentsUnits) throw draftCodingFailure()
  let index = 0
  const skip = () => {
    while (index < raw.length && /[ \t\n\r]/.test(raw[index]!)) index++
  }
  function take(expected: string): boolean {
    skip()
    if (raw[index] !== expected) return false
    index++
    return true
  }
  function literal(): string {
    skip()
    const start = index
    if (raw[index++] !== '"') throw draftCodingFailure()
    while (index < raw.length) {
      const char = raw[index++]!
      if (char === '"') {
        const parsed: unknown = JSON.parse(raw.slice(start, index))
        if (typeof parsed !== 'string' || !parsed.isWellFormed()) throw draftCodingFailure()
        return parsed
      }
      // JSON strings must escape every C0 control. Scan explicitly rather than
      // accepting arbitrary content or relying on a control-character regex.
      if (char.charCodeAt(0) < 32) throw draftCodingFailure()
      if (char !== '\\') continue
      const escape = raw[index++]
      if (escape === 'u') {
        if (!/^[0-9a-fA-F]{4}$/.test(raw.slice(index, index + 4))) throw draftCodingFailure()
        index += 4
      } else if (!escape || !'"\\/bfnrt'.includes(escape)) throw draftCodingFailure()
    }
    throw draftCodingFailure()
  }
  if (!take('{')) throw draftCodingFailure()
  const result: Record<string, string> = Object.create(null) as Record<string, string>
  if (!take('}')) {
    for (;;) {
      const name = literal()
      if (!names.includes(name) || Object.hasOwn(result, name) || !take(':'))
        throw draftCodingFailure()
      result[name] = literal()
      if (take('}')) break
      if (!take(',')) throw draftCodingFailure()
    }
  }
  skip()
  if (index !== raw.length || Object.keys(result).length !== names.length)
    throw draftCodingFailure()
  return result
}

// A rejected/locked cleanup does not prove the previous transport is gone. The
// adapter permanently retires its transport lease in that ambiguous case.
export class DraftCodingTransportCleanupError extends Error {
  constructor() {
    super('Draft coding request failed.')
  }
}

async function discardResponse(response: Response) {
  try {
    await response.body?.cancel()
  } catch {
    throw new DraftCodingTransportCleanupError()
  }
}

export async function readDraftCodingJson(
  response: Response,
  signal: AbortSignal,
): Promise<unknown> {
  const type = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
  const length = response.headers.get('content-length')
  if (
    signal.aborted ||
    response.status !== 200 ||
    response.redirected ||
    !response.body ||
    type !== 'application/json' ||
    (length !== null && (!/^\d+$/.test(length) || Number(length) > maxResponseBytes))
  ) {
    // Wait for actual cleanup. If it never settles, the caller must stay busy.
    await discardResponse(response)
    throw draftCodingFailure()
  }
  let reader: ReadableStreamDefaultReader<Uint8Array>
  try {
    reader = response.body.getReader()
  } catch {
    throw new DraftCodingTransportCleanupError()
  }
  let cancellation: Promise<void> | undefined
  function cancel() {
    cancellation ??= Promise.resolve().then(() => reader.cancel())
    // The abort listener itself cannot await, but the finalizer always does.
    void cancellation.catch(() => {})
    return cancellation
  }
  const onAbort = () => void cancel()
  signal.addEventListener('abort', onAbort, { once: true })
  if (signal.aborted) onAbort()
  let complete = false
  let succeeded = false
  let value: unknown
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true })
    const parts: string[] = []
    let chunks = 0
    let bytes = 0
    for (;;) {
      signal.throwIfAborted()
      // Await the actual read; a locally rejected race would let the next run
      // start while a broken transport is still reading the previous response.
      const chunk = await reader.read()
      complete = chunk.done
      signal.throwIfAborted()
      if (chunk.done) {
        parts.push(decoder.decode())
        value = JSON.parse(parts.join('')) as unknown
        succeeded = true
        break
      }
      bytes += chunk.value.byteLength
      if (++chunks > maxChunks || bytes > maxResponseBytes) throw draftCodingFailure()
      parts.push(decoder.decode(chunk.value, { stream: true }))
    }
  } catch {
    // Report the outcome only after transport cleanup has actually settled.
  }
  signal.removeEventListener('abort', onAbort)
  try {
    if (cancellation) await cancellation
    else if (!complete) await cancel()
    reader.releaseLock()
  } catch {
    // An uncertain cleanup must poison the adapter transport lease, even if
    // JSON parsing succeeded. Do not return a result before this check.
    throw new DraftCodingTransportCleanupError()
  }
  if (!succeeded) throw draftCodingFailure()
  return value
}
