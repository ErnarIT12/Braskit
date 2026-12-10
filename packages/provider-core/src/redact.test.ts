import { describe, expect, test } from 'vitest'
import { ProviderEvent } from './events.ts'
import { redactAndTruncate, redactSecrets } from './redact.ts'

// Made up, and short enough not to look like a real key to a leak scanner.
const key = 'sk-ant-api03-Zm9v_YmFy-Qx'
// A key of the real length is put together here, so that the file holds none.
const realKey = (kind: string) => ['sk', 'ant', kind, 'a'.repeat(95)].join('-')

describe('redactSecrets', () => {
  test.each([
    [`failed with ${key}.`, 'failed with [redacted].'],
    [`(${key})`, '([redacted])'],
    ['Authorization: Bearer x', 'Authorization: [redacted]'],
    ['sent bearer abc.def-123 upstream', 'sent bearer [redacted] upstream'],
    ['{"authorization":"Basic dXNlcjpwYXNz"}', '{"authorization":"[redacted]"}'],
    ['Cookie: a=1; b=2', 'Cookie: [redacted]'],
    ['ANTHROPIC_API_KEY=x', 'ANTHROPIC_API_KEY=[redacted]'],
    ['failed: ANTHROPIC_API_KEY=abc', 'failed: ANTHROPIC_API_KEY=[redacted]'],
    ['aws_secret_access_key = x', 'aws_secret_access_key = [redacted]'],
    ['"apiKey": "x"', '"apiKey": "[redacted]"'],
    ["password='two words', next", "password='[redacted]', next"],
    ['{"client_secret":"a \\"b\\" c","n":1}', '{"client_secret":"[redacted]","n":1}'],
    ['APIToken: abc', 'APIToken: [redacted]'],
    ['x-api-key: abc', 'x-api-key: [redacted]'],
    ['GOOGLE_APPLICATION_CREDENTIALS=C:\\k.json', 'GOOGLE_APPLICATION_CREDENTIALS=[redacted]'],
    ['https://host/p?access_token=abc&x=1', 'https://host/p?access_token=[redacted]&x=1'],
    ['TOKEN="unterminated value', 'TOKEN="[redacted]'],
    ['"Enter password:"hunter2 and more', '"Enter password:"[redacted]'],
    // The quote that would close the value has text glued to it, so it is the quote of an
    // outer string, and the whole line is hidden.
    ['{"msg":"Enter password:","api_key":"secret"}', '{"msg":"Enter password:"[redacted]'],
    ['Enter "password:", api_key="secret"', 'Enter "password:"[redacted]'],
    ['credential=abc', 'credential=[redacted]'],
    ['sk-ant-abcdefgh', '[redacted]'],
  ])('redacts %j', (input, expected) => {
    expect(redactSecrets(input)).toBe(expected)
  })

  test('leaves no part of a key in the text of an error', () => {
    const stderr = [
      `API Error: 401 invalid x-api-key ${key}`,
      `  at env ANTHROPIC_API_KEY=${key}`,
      `  headers: {"x-api-key": "${key}"}`,
    ].join('\n')
    const safe = redactSecrets(stderr)
    expect(safe).not.toContain('sk-ant')
    expect(safe).not.toContain('Zm9v')
    expect(safe).toContain('API Error: 401')
  })

  test.each([
    'tokenizer=x',
    'max_tokens: 4096',
    '{"inputTokens":12,"max_tokens":8}',
    'the token expired',
    'secretary: Ann',
    'ANTHROPIC_API_KEY=',
    'ANTHROPIC_API_KEY=[redacted]',
    'sk-ant-short',
    'sk-ant-abcdefg',
  ])('leaves %j alone', (text) => {
    expect(redactSecrets(text)).toBe(text)
  })

  test.each(['api03', 'oat01'])('hides the whole of a long %s key', (kind) => {
    expect(redactSecrets(`401 for ${realKey(kind)} today`)).toBe('401 for [redacted] today')
  })

  // A megabyte each. A scanner that reads a character again for every position before it
  // would not finish within the time a test is given.
  const huge = (unit: string) => unit.repeat(Math.ceil(1_000_000 / unit.length))
  test.each([
    ['one long name', huge('a')],
    ['a long dashed name', huge('api-')],
    ['names and spaces', huge('token ')],
    ['a name and a long gap', `token${huge(' ')}x`],
    ['separators', huge('token=')],
    ['quotes that do not close', huge('token="x ')],
    ['quotes glued to text', huge('token="x"y')],
    ['escapes', `authorization:"${huge('\\\\')}`],
    ['headers on many lines', huge('cookie:"\\\n')],
    ['bearer words', huge('bearer ')],
    ['key prefixes', huge('sk-ant-')],
    ['camel case', `${huge('aB')}Token=x`],
  ])('reads %s in linear time', (_, text) => {
    expect(redactSecrets(text).length).toBeGreaterThan(0)
  })
})

describe('redactAndTruncate', () => {
  test('leaves no part of a key that crosses the limit', () => {
    const text = `request with ${realKey('api03')} failed`
    for (let max = 0; max <= text.length; max++) {
      const cut = redactAndTruncate(text, max).text
      expect(cut.length).toBeLessThanOrEqual(max)
      expect(cut).not.toContain('sk-')
    }
    expect(redactAndTruncate(text, 100)).toEqual({
      text: 'request with [redacted] failed',
      truncated: false,
    })
  })

  // `[redacted]` is longer than a short secret.
  test('keeps the text within the limit of an event after hiding a short secret', () => {
    const { text, truncated } = redactAndTruncate(`${'a'.repeat(992)} token=x`, 1000)
    expect(truncated).toBe(true)
    expect(text).toHaveLength(1000)
    const event = { type: 'session_error', code: 'crashed', message: text, retryable: false }
    expect(ProviderEvent.safeParse(event).success).toBe(true)
  })
})
