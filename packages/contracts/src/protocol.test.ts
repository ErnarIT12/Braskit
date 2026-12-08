import { describe, expect, test } from 'vitest'
import { checkHello, decodeClientMessage, decodeServerMessage } from './protocol.ts'

const hello = {
  type: 'hello',
  token: 'a'.repeat(43),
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
  test('passes a newer protocol to handshake negotiation', () => {
    const newer = { ...hello, protocol: 2 }
    expect(decodeClientMessage(JSON.stringify(newer))).toEqual({ ok: true, message: newer })
  })
  test.each([0, -1, 1.5, '1'])('rejects invalid protocol %j', (protocol) => {
    expect(decodeClientMessage(JSON.stringify({ ...hello, protocol }))).toEqual(malformed)
  })
  test.each([
    { name: '', version: '1' },
    { name: 'web', version: '' },
    { name: 'web', version: 'x'.repeat(33) },
  ])('rejects invalid client metadata %j', (client) => {
    expect(decodeClientMessage(JSON.stringify({ ...hello, client }))).toEqual(malformed)
  })
  test.each(['', '""', 'null', '[]', '123'])('requires an object for input %j', (raw) => {
    expect(decodeClientMessage(raw)).toEqual(malformed)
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
  const welcome = {
    type: 'welcome',
    session: { id: 'owner', scopes: ['read'] },
    protocol: 1,
    server: { name: 'braskit-server', version: '1' },
  }
  test('decodes welcome and error messages', () => {
    expect(decodeServerMessage(JSON.stringify(welcome))).toEqual(welcome)
    expect(decodeServerMessage(JSON.stringify(malformed.error))).toEqual(malformed.error)
  })
  test('strips extra welcome and server fields', () => {
    const raw = { ...welcome, extra: true, server: { ...welcome.server, extra: true } }
    expect(decodeServerMessage(JSON.stringify(raw))).toEqual(welcome)
  })
  test('decodes protocol mismatch errors and strips extra fields', () => {
    const mismatch = {
      ...malformed.error,
      code: 'protocol_mismatch',
      message: 'Unsupported protocol 2; server supports 1',
    }
    expect(decodeServerMessage(JSON.stringify({ ...mismatch, extra: true }))).toEqual(mismatch)
  })
  test.each([
    ['unknown protocol', { ...welcome, protocol: 2 }],
    ['unknown server', { ...welcome, server: { ...welcome.server, name: 'other' } }],
    ['empty server version', { ...welcome, server: { ...welcome.server, version: '' } }],
  ] as const)('rejects a welcome with %s', (_, message) => {
    expect(decodeServerMessage(JSON.stringify(message))).toBeNull()
  })
  test.each([
    ['unknown code', { code: 'unknown' }],
    ['empty message', { message: '' }],
    ['overlong message', { message: 'x'.repeat(501) }],
    ['string protocol', { supported: ['1'] }],
    ['fractional protocol', { supported: [1.5] }],
    ['zero protocol', { supported: [0] }],
  ] as const)('rejects an error with %s', (_, fields) => {
    expect(decodeServerMessage(JSON.stringify({ ...malformed.error, ...fields }))).toBeNull()
  })
  test('rejects malformed JSON and unexpected messages', () => {
    expect(decodeServerMessage('nope')).toBeNull()
    expect(decodeServerMessage('[]')).toBeNull()
  })
})
