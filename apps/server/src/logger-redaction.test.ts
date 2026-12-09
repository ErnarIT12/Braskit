import { PassThrough } from 'node:stream'
import { describe, expect, test } from 'vitest'
import { createLaunchToken } from './auth/token.ts'
import { createLogger, redactToken } from './logger.ts'

function capture() {
  const stream = new PassThrough()
  let output = ''
  stream.on('data', (chunk) => (output += String(chunk)))
  return { stream, output: () => output }
}
// Each text goes in as a message and as a detail, the two places the logger reads text from.
function logged(text: string) {
  const { stream, output } = capture()
  createLogger({ stream }).error(text, { text })
  return output()
}

describe('text that carries a secret', () => {
  test.each([
    { text: 'token=s3cr3t', hidden: ['s3cr3t'] },
    { text: 'access_token=s3cr3t', hidden: ['s3cr3t'] },
    { text: 'refreshToken: s3cr3t', hidden: ['s3cr3t'] },
    { text: 'password=s3cr3t', hidden: ['s3cr3t'] },
    { text: '{"secret":"s3cr3t"}', hidden: ['s3cr3t'] },
    { text: 'Authorization: Bearer s3cr3t', hidden: ['s3cr3t'] },
    { text: '{"Authorization":"Bearer s3cr3t"}', hidden: ['s3cr3t'] },
    { text: 'Rejected the Bearer s3cr3t of a client', hidden: ['s3cr3t'] },
    { text: '{"Cookie":"a=1; session=s3cr3t"}', hidden: ['s3cr3t', 'session', 'a=1'] },
    { text: 'Cookie: a=1; session=s3cr3t', hidden: ['s3cr3t', 'session', 'a=1'] },
    { text: 'Set-Cookie: id=s3cr3t; Path=/', hidden: ['s3cr3t', 'Path'] },
    { text: 'Open http://127.0.0.1:5173/?server=ws#token=s3cr3t', hidden: ['s3cr3t'] },
    // A phrase such as this one is cut as well. The pattern cannot tell it from a value.
    { text: 'Invalid token: s3cr3t', hidden: ['s3cr3t'] },
  ])('hides the value in $text', ({ text, hidden }) => {
    const output = logged(text)
    for (const value of hidden) expect(output).not.toContain(value)
    expect(output).toContain('[redacted]')
  })

  test.each([
    'Error in tokenizer: unexpected EOF',
    'C:\\Projects\\MyProject-2026-12-08-Feature-Implementation',
    'C:\\src\\VeryLongComponentNameForProjectManagementUI.tsx',
    // 43 characters of base64, but not the token of any server.
    'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWY',
    // 43 characters of mixed case in a path.
    `/srv/${'aB'.repeat(21)}c/app`,
    "Unexpected token '}' in JSON",
  ])('keeps %s', (text) => {
    expect(logged(text)).toContain(`[error] ${text} {"text":${JSON.stringify(text)}}`)
  })

  test('has the 43-character cases at the length of a launch token', () => {
    expect('QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWY').toHaveLength(createLaunchToken().length)
    expect(`${'aB'.repeat(21)}c`).toHaveLength(createLaunchToken().length)
  })
})

describe('a credential named by an object key', () => {
  test.each([
    { name: 'ANTHROPIC_API_KEY', value: 'key-value-one' },
    { name: 'apiKey', value: 'key-value-two' },
    { name: 'api_key', value: 'key-value-three' },
    { name: 'API-KEY', value: 'key-value-four' },
    { name: 'credentials', value: 'key-value-five' },
  ])('hides the value of $name', ({ name, value }) => {
    const { stream, output } = capture()
    createLogger({ stream }).warn('Config', { [name]: value })
    expect(output()).not.toContain(value)
    expect(output()).toContain('"[redacted]"')
  })

  test('hides keys in a nested object and in an array', () => {
    const { stream, output } = capture()
    createLogger({ stream }).warn('Config', {
      env: { ANTHROPIC_API_KEY: 'nested-value', name: 'shown' },
      list: [{ apiKey: 'array-value' }],
    })
    expect(output()).not.toContain('nested-value')
    expect(output()).not.toContain('array-value')
    expect(output()).toContain('"name":"shown"')
  })
})

describe('a credential named in text', () => {
  test.each([
    { text: 'failed: ANTHROPIC_API_KEY=abc', secret: 'abc' },
    { text: '"apiKey": "abc"', secret: 'abc' },
    { text: 'aws_secret_access_key=abc', secret: 'abc' },
    { text: 'access_token=abc', secret: 'abc' },
    { text: 'credentials=abc', secret: 'abc' },
  ])('hides the value in $text', ({ text, secret }) => {
    const output = logged(text)
    expect(output).not.toContain(secret)
    expect(output).toContain('[redacted]')
  })

  test('keeps a word that merely starts with a secret word', () => {
    expect(logged('tokenizer=x')).toContain('tokenizer=x')
  })

  test('does not mask a value that is already hidden', () => {
    expect(logged('token=[redacted]')).toContain('token=[redacted]')
  })

  test('masks only the value in a URL query', () => {
    const output = logged('GET /?api_key=abc&x=1')
    expect(output).not.toContain('api_key=abc')
    expect(output).toContain('?api_key=[redacted]&x=1')
  })

  test('masks a key in the message of an error', () => {
    const { stream, output } = capture()
    createLogger({ stream }).error('Failed', {
      error: new Error('failed: ANTHROPIC_API_KEY=abc'),
    })
    expect(output()).not.toContain('abc')
    expect(output()).toContain('[redacted]')
  })
})

// The text of a message after the level, with nothing else on the line.
function written(text: string) {
  const { stream, output } = capture()
  createLogger({ stream }).error(text)
  return output()
    .replace(/^\S+ \[error\] /, '')
    .replace(/\n$/, '')
}

describe('a credential whose value is quoted', () => {
  test.each([
    { text: 'api_key="my secret value"', expected: 'api_key="[redacted]"' },
    { text: '{"apiKey": "my secret value"}', expected: '{"apiKey": "[redacted]"}' },
    { text: "password='two words'", expected: "password='[redacted]'" },
    { text: '{"api_key":"a;b=c"}', expected: '{"api_key":"[redacted]"}' },
    { text: 'token="a, b & c}" next', expected: 'token="[redacted]" next' },
    { text: 'token="a \\"b\\" c" next', expected: 'token="[redacted]" next' },
    { text: 'password="never closed', expected: 'password="[redacted]' },
    { text: 'password="never\nclosed', expected: 'password="[redacted]\\nclosed' },
    { text: 'token="[redacted]"', expected: 'token="[redacted]"' },
  ])('cuts the value in $text whole', ({ text, expected }) => {
    expect(written(text)).toBe(expected)
  })
})

// A quote after a separator can also close a string that ends there, as in "Enter password:". What
// looks like the matching quote then opens the next string, and nothing after it may be left open.
describe('a quote that closes an outer string', () => {
  test.each([
    '{"msg":"Enter password:","api_key":"abc"}',
    'Enter "password:", api_key="abc"',
    "Enter 'token:', password='abc'",
    'password="x""abc"',
  ])('hides what follows it in %s', (text) => {
    const output = written(text)
    expect(output).not.toContain('abc')
    expect(output).toContain('[redacted]')
  })

  test.each([
    { text: '<c token="abc"/>', expected: '<c token="[redacted]"/>' },
    { text: 'password="abc": rejected', expected: 'password="[redacted]": rejected' },
    { text: '(secret="abc")', expected: '(secret="[redacted]")' },
  ])('keeps the text after the value in $text', ({ text, expected }) => {
    expect(written(text)).toBe(expected)
  })
})

describe('the name of a credential', () => {
  test.each([
    'APIToken=abc',
    'AWSSecret=abc',
    'CSRFToken=abc',
    'DBPassword=abc',
    'AWSSecretAccessKey=abc',
    'X-Api-Key: abc',
    'client_secret=abc',
    'credential=abc',
    'apikey=abc',
    'APIKEY=abc',
    '{"auth.token": "abc"}',
    '{"anthropic.api_key": "abc"}',
    'config.apiKey=abc',
  ])('hides the value in %s', (text) => {
    const output = written(text)
    expect(output).not.toContain('abc')
    expect(output).toContain('[redacted]')
  })

  test.each([
    'max_tokens=4096',
    'tokenizer=x',
    'model=x',
    'APITokenizer=x',
    'keyboard: x',
    'a.b.c=d',
  ])('keeps the value in %s', (text) => {
    expect(written(text)).toBe(text)
  })

  test('hides the whole of a base64 value', () => {
    expect(written('api_key=YWJj==')).toBe('api_key=[redacted]')
  })

  test('is found in the cause of an error', () => {
    const { stream, output } = capture()
    const error = new Error('outer', { cause: new Error('failed: ANTHROPIC_API_KEY=abc') })
    createLogger({ stream }).error('Failed', { error })
    expect(output()).not.toContain('abc')
    expect(output()).toContain('ANTHROPIC_API_KEY=[redacted]')
  })
})

// The logger cleans every entry, and an entry can be megabytes of a stack, a JSON dump or the
// output of a tool. The sizes are those at which a scan that is quadratic in the length of the
// text runs for minutes, which ends the test at its timeout, and a linear one for milliseconds.
describe('text of a large size', () => {
  function pairs(length: number) {
    const parts: string[] = []
    for (let size = 0, index = 0; size < length; index++) {
      const part = JSON.stringify({ id: index, name: `item${index}`, path: '/srv/app', ok: true })
      parts.push(part)
      size += part.length + 1
    }
    return `[${parts.join(',')}]`
  }

  test('is scanned in linear time', () => {
    const large = 1_000_000
    const texts = [
      'a:'.repeat(175_000),
      'a='.repeat(175_000),
      'a: '.repeat(large / 3),
      'a'.repeat(110_000),
      `"${'a'.repeat(110_000)}"`,
      pairs(large),
      `API${'A'.repeat(large)}=x`,
      `${'a'.repeat(large)}Token=x`,
    ]
    const { stream, output } = capture()
    const logger = createLogger({ stream })
    for (const text of texts) logger.warn(text)
    expect(output()).toContain('Token=[redacted]')
    expect(output()).toContain('=x')
  })
})

describe('a key value without a name', () => {
  test('is hidden wherever it stands', () => {
    const output = logged('Request failed for sk-ant-test1234567890 in the request')
    expect(output).not.toContain('sk-ant-test1234567890')
    expect(output).toContain('Request failed for [redacted] in the request')
  })

  test('needs at least eight characters after the prefix', () => {
    expect(logged('Left sk-ant-test123 alone')).toContain('sk-ant-test123')
  })
})

describe('the token of the server', () => {
  const token = createLaunchToken()
  function wrapped() {
    const { stream, output } = capture()
    return { logger: redactToken(createLogger({ stream }), token), output }
  }

  test('is hidden in a message and in details at any depth', () => {
    const { logger, output } = wrapped()
    logger.warn(`Bad value ${token}`, {
      note: `plain ${token}`,
      nested: { list: [{ deep: `${token}!` }] },
      url: new URL(`http://127.0.0.1/${token}`),
    })
    expect(output()).not.toContain(token)
    expect(output().match(/\[redacted\]/g)?.length).toBeGreaterThanOrEqual(4)
  })

  test('is hidden in the message, stack and cause of an error', () => {
    const { logger, output } = wrapped()
    const stacked = new Error('plain')
    stacked.stack = `Error: plain\n    at ${token}`
    logger.error('Failed', {
      message: new Error(`Cannot use "${token}"`),
      stacked,
      cause: new Error('outer', { cause: new Error(`inner ${token}`) }),
    })
    expect(output()).not.toContain(token)
    expect(output()).toContain('"message":"outer"')
  })

  test('is hidden where the secret patterns see nothing', () => {
    // Nothing in this text names a secret, so only the token itself gives it away.
    const { logger, output } = wrapped()
    logger.info(`Unexpected ${token} in the request`)
    expect(output()).not.toContain(token)
    const { stream, output: plain } = capture()
    createLogger({ stream }).info(`Unexpected ${token} in the request`)
    expect(plain()).toContain(token)
  })

  test('leaves another string of the same shape alone', () => {
    const { logger, output } = wrapped()
    const other = createLaunchToken()
    logger.info(`Opened ${other}`, { path: `/srv/${other}/app` })
    expect(output()).toContain(`Opened ${other} {"path":"/srv/${other}/app"}`)
  })

  test('keeps the other methods of the logger', async () => {
    const { stream } = capture()
    const logger = createLogger({ stream })
    const wrappedLogger = redactToken(logger, token)
    expect(wrappedLogger.close).toBe(logger.close)
    wrappedLogger.info('still there')
    await wrappedLogger.close()
  })

  test('survives details that cannot be copied', () => {
    const { logger, output } = wrapped()
    const loop: Record<string, unknown> = { token: 'x' }
    loop.self = loop
    const hostile = {
      get value(): string {
        throw new Error('getter')
      },
    }
    expect(() => logger.warn(`Cycle ${token}`, { loop, hostile })).not.toThrow()
    expect(output()).not.toContain(token)
  })
})
