import { describe, expect, test } from 'vitest'
import { checkHello, decodeClientMessage, decodeServerMessage } from './protocol.ts'

const hello = {
  type: 'hello',
  protocol: 1,
  client: { name: 'braskit-web', version: '0.0.0' },
} as const
const malformed = {
  ok: false,
  error: { type: 'error', code: 'bad_message', message: 'Malformed message', supported: [1] },
}

describe('decodeClientMessage', () => {
  test('accepts a hello and strips unknown fields', () => {
    expect(
      decodeClientMessage(
        JSON.stringify({ ...hello, extra: true, client: { ...hello.client, extra: true } }),
      ),
    ).toEqual({ ok: true, message: hello })
  })
  test('rejects malformed JSON', () => {
    expect(decodeClientMessage('{')).toEqual(malformed)
  })
  test('rejects unknown message types', () => {
    expect(decodeClientMessage('{"type":"shutdown"}')).toEqual(malformed)
  })
  test('requires client information', () => {
    expect(decodeClientMessage('{"type":"hello","protocol":1}')).toEqual(malformed)
  })
  test('limits client name length', () => {
    expect(
      decodeClientMessage(
        JSON.stringify({ ...hello, client: { ...hello.client, name: 'x'.repeat(65) } }),
      ),
    ).toEqual(malformed)
  })
})

describe('checkHello', () => {
  test('accepts the current protocol', () => {
    expect(checkHello(hello)).toBeNull()
  })
  test('reports the supported version on mismatch', () => {
    expect(checkHello({ ...hello, protocol: 2 })).toEqual({
      type: 'error',
      code: 'protocol_mismatch',
      message: 'Unsupported protocol 2; server supports 1',
      supported: [1],
    })
  })
})

describe('decodeServerMessage', () => {
  test('decodes welcome and error messages', () => {
    const welcome = {
      type: 'welcome',
      protocol: 1,
      server: { name: 'braskit-server', version: '1' },
    }
    expect(decodeServerMessage(JSON.stringify(welcome))).toEqual(welcome)
    expect(decodeServerMessage(JSON.stringify(malformed.error))).toEqual(malformed.error)
  })
  test('rejects malformed JSON and unexpected messages', () => {
    expect(decodeServerMessage('nope')).toBeNull()
    expect(decodeServerMessage('[]')).toBeNull()
  })
})
