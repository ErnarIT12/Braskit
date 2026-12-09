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
