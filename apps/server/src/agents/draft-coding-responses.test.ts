import assert from 'node:assert/strict'
import { test } from 'vitest'
import {
  READ_APPROVED_RANGE,
  PROPOSE_EXACT_EDIT,
  parseDraftCodingOutput,
  parseLiteralArguments,
  readDraftCodingJson,
} from './draft-coding-responses.ts'

const failure = /Draft coding request failed\./
const call = {
  id: 'fc_first',
  type: 'function_call',
  call_id: 'call_first',
  name: READ_APPROVED_RANGE,
  arguments: '{}',
  status: 'completed',
}
const reasoning = {
  id: 'rs_first',
  type: 'reasoning',
  summary: [],
  encrypted_content: 'encrypted_content=',
}
const response = (output: unknown[], overrides = {}) => ({
  status: 'completed',
  output,
  error: null,
  incomplete_details: null,
  ...overrides,
})

test('only a completed single tool call and bounded continuation reasoning are decoded', () => {
  assert.deepEqual(parseDraftCodingOutput(response([reasoning, call]), READ_APPROVED_RANGE), {
    items: [reasoning, call],
    call,
  })
  assert.deepEqual(parseDraftCodingOutput(response([call]), READ_APPROVED_RANGE).items, [call])
  const direct = { ...call, async: false, caller: { type: 'direct' }, namespace: null }
  assert.deepEqual(parseDraftCodingOutput(response([direct]), READ_APPROVED_RANGE).call, direct)
  for (const value of [
    null,
    response([], { status: 'incomplete' }),
    response([call], { status: 'failed' }),
    response([call], { error: { message: 'private error' } }),
    response([call], { incomplete_details: {} }),
    response([]),
    response([reasoning]),
    response([call, call]),
    response([call, { ...reasoning, id: 'after_call' }]),
    response([reasoning, { ...call, id: reasoning.id }]),
    response([call, { ...call, id: 'second' }]),
    response([{ ...call, name: PROPOSE_EXACT_EDIT }]),
    response([{ ...call, name: 'shell' }]),
    response([{ ...call, type: 'message' }]),
    response([{ ...call, type: 'web_search_call' }]),
    response([{ ...call, status: 'in_progress' }]),
    response([{ ...call, call_id: 'not an id' }]),
    response([{ ...call, arguments: 'x'.repeat(32_001) }]),
    response([{ ...call, extra_tool: 'shell' }]),
    response([{ ...call, async: true }]),
    response([{ ...call, caller: { type: 'program', caller_id: 'shell' } }]),
    response([{ ...call, caller: { type: 'direct', caller_id: 'extra' } }]),
    response([{ ...call, namespace: 'other' }]),
    response([{ ...reasoning, encrypted_content: null }, call]),
    response([{ ...reasoning, encrypted_content: 'x'.repeat(96_001) }, call]),
    response([{ ...reasoning, summary: [{ type: 'output_text', text: 'wrong' }] }, call]),
    response([{ ...reasoning, content: [{ type: 'unexpected' }] }, call]),
  ]) {
    assert.throws(() => parseDraftCodingOutput(value, READ_APPROVED_RANGE), failure)
  }
})

test('flat literal arguments reject duplicate, disguised duplicate, nested and ambiguous inputs', () => {
  assert.deepEqual(Object.keys(parseLiteralArguments(' { } \n\t ', [])), [])
  const args = parseLiteralArguments('{"new_text":"a\\n\\t\\uD83D\\uDE00","old_text":"\\"b\\""}', [
    'old_text',
    'new_text',
  ])
  assert.equal(args.old_text, '"b"')
  assert.equal(args.new_text, 'a\n\t😀')
  for (const raw of [
    '{}',
    '{"old_text":"a"}',
    '{"old_text":"a","new_text":"b","path":"x"}',
    '{"old_text":"a","new_text":"b","old_text":"a"}',
    '{"old_text":"a","new_text":"b","\\u006fld_text":"other"}',
    '{"old_text":true,"new_text":"b"}',
    '{"old_text":{},"new_text":"b"}',
    '{"old_text":"a","new_text":["b"]}',
    '{"old_text":"a","new_text":"b",}',
    '{"old_text":"a","new_text":"b"}{}',
    '{"old_text":"a","new_text":"\\uD800"}',
    '{"old_text":"a","new_text":"x\ny"}',
    '["a","b"]',
  ]) {
    assert.throws(() => parseLiteralArguments(raw, ['old_text', 'new_text']), failure)
  }
  assert.throws(() => parseLiteralArguments('{"path":"x"}', []), failure)
  for (let code = 0; code < 32; code++)
    assert.throws(
      () =>
        parseLiteralArguments('{"old_text":"a' + String.fromCharCode(code) + 'b","new_text":"c"}', [
          'old_text',
          'new_text',
        ]),
      failure,
    )
})

test('rejects invalid status, content type, byte cap, and malformed UTF-8 before parsing', async () => {
  const signal = new AbortController().signal
  const headers = { 'Content-Type': 'application/json; charset=utf-8' }
  const json = JSON.stringify(response([call]))
  assert.deepEqual(
    await readDraftCodingJson(new Response(json, { headers }), signal),
    response([call]),
  )
  for (const value of [
    new Response(json, { status: 401, headers }),
    new Response(json, { headers: { 'Content-Type': 'text/html' } }),
    new Response(json, { headers: { ...headers, 'Content-Length': '262145' } }),
    new Response(new Uint8Array(256 * 1024 + 1), { headers }),
    new Response(new Uint8Array([0xc3, 0x28]), { headers }),
    new Response('{', { headers }),
    new Response(null, { headers }),
  ]) {
    await assert.rejects(readDraftCodingJson(value, signal), failure)
  }
})
