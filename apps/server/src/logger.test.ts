import { closeSync, writeSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createLogger } from './logger.ts'

// The real calls, wrapped so that a test can make one of them fail and see which are made.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, writeSync: vi.fn(actual.writeSync), closeSync: vi.fn(actual.closeSync) }
})

let dir: string
const loggers: ReturnType<typeof createLogger>[] = []
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'braskit-'))
})
afterEach(async () => {
  await Promise.all(loggers.splice(0).map((logger) => logger.close()))
  await rm(dir, { recursive: true, force: true })
})

function setup(file?: string) {
  const stream = new PassThrough()
  let output = ''
  stream.on('data', (chunk) => (output += String(chunk)))
  const logger = createLogger({ stream, ...(file !== undefined && { file }) })
  loggers.push(logger)
  return { logger, stream, output: () => output }
}
const stamp = String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z`

test('writes the time, level, message and details to the stream and the file', async () => {
  const file = join(dir, 'logs', 'server.log')
  const { logger, output } = setup(file)
  logger.info('Started', { port: 4000 })
  logger.warn('Slow')
  logger.error('Failed', { code: 'EIO' })
  expect(output()).toMatch(
    new RegExp(
      `^${stamp} \\[info\\] Started \\{"port":4000\\}\n` +
        `${stamp} \\[warn\\] Slow\n` +
        `${stamp} \\[error\\] Failed \\{"code":"EIO"\\}\n$`,
    ),
  )
  expect(await readFile(file, 'utf8')).toBe(output())
})

test('keeps one line per entry', () => {
  const { logger, output } = setup()
  logger.warn('first\r\nsecond', { text: 'third\nfourth' })
  expect(output().trimEnd().split('\n')).toHaveLength(1)
})

test('keeps the log of the previous start', async () => {
  const file = join(dir, 'server.log')
  await writeFile(join(dir, 'server.prev.log'), 'oldest\n')
  await writeFile(file, 'previous\n')
  const { logger } = setup(file)
  logger.info('current')
  logger.info('again')
  expect(await readFile(join(dir, 'server.prev.log'), 'utf8')).toBe('previous\n')
  expect(await readFile(file, 'utf8')).toMatch(/current\n.*again\n$/)
})

// A second server on the same data directory is refused before it logs anything.
test('leaves the files alone until there is something to write', async () => {
  const file = join(dir, 'server.log')
  await writeFile(file, 'running server\n')
  const { logger } = setup(file)
  await logger.close()
  expect(await readdir(dir)).toEqual(['server.log'])
  expect(await readFile(file, 'utf8')).toBe('running server\n')
})

test('stops writing to the file once closed', async () => {
  const file = join(dir, 'server.log')
  const { logger, output } = setup(file)
  logger.info('before')
  await logger.close()
  logger.info('after')
  expect(await readFile(file, 'utf8')).not.toContain('after')
  expect(output()).toContain('after')
})

test('keeps logging to the stream when the file cannot be opened', async () => {
  const blocker = join(dir, 'not-a-directory')
  await writeFile(blocker, '')
  const { logger, output } = setup(join(blocker, 'server.log'))
  logger.error('first')
  logger.error('second')
  expect(output()).toContain('first')
  expect(output()).toContain('second')
  expect(output().match(/Could not write the log file/g)).toHaveLength(1)
})

test('releases the file when a write to it fails', () => {
  const { logger, output } = setup(join(dir, 'server.log'))
  logger.info('opens the file')
  const descriptor = vi.mocked(writeSync).mock.lastCall?.[0]
  vi.mocked(writeSync).mockImplementationOnce(() => {
    throw new Error('ENOSPC')
  })
  logger.info('fails')
  expect(closeSync).toHaveBeenLastCalledWith(descriptor)
  const writes = vi.mocked(writeSync).mock.calls.length
  logger.info('goes to the stream only')
  expect(vi.mocked(writeSync).mock.calls).toHaveLength(writes)
  expect(output()).toContain('Could not write the log file')
})

test('survives a stream that fails, and detaches from it on close', async () => {
  const { logger, stream } = setup()
  expect(() => stream.emit('error', new Error('EPIPE'))).not.toThrow()
  await logger.close()
  expect(stream.listenerCount('error')).toBe(0)
})

describe('redaction', () => {
  test('hides values of secret keys at any depth', () => {
    const { logger, output } = setup()
    logger.warn('Request', {
      token: 'abc-value',
      nested: { Authorization: 'x-value', list: [{ cookie: 'y-value' }] },
      clientSecret: { inner: 'deep-value' },
      PASSWORD: 12345,
      name: 'ok',
    })
    for (const secret of ['abc-value', 'x-value', 'y-value', 'deep-value', '12345'])
      expect(output()).not.toContain(secret)
    expect(output()).toContain(
      '{"token":"[redacted]","nested":{"Authorization":"[redacted]","list":[{"cookie":"[redacted]"}]},' +
        '"clientSecret":"[redacted]","PASSWORD":"[redacted]","name":"ok"}',
    )
  })

  test.each([
    ['a login link', 'Open http://127.0.0.1:5173/?server=ws#token=hidden-value', 'hidden-value'],
    ['a JSON snippet', 'Unexpected input {"token":"hidden-value"}', 'hidden-value'],
    ['a labelled value', 'Invalid password: hidden-value', 'hidden-value'],
    ['a bearer header', 'Rejected Authorization: Bearer hidden-value', 'hidden-value'],
    ['a bare bearer value', 'Rejected Bearer hidden-value', 'hidden-value'],
    ['a cookie header', 'Got Cookie: a=1; b=hidden-value', 'hidden-value'],
  ])('hides secrets quoted by %s', (_, text, secret) => {
    const { logger, output } = setup()
    logger.error(text, { reason: text, error: new Error(text) })
    expect(output()).not.toContain(secret)
    expect(output()).toContain('[redacted]')
  })

  test('keeps identifiers, paths and ordinary parser messages', () => {
    const { logger, output } = setup()
    const details = {
      id: '8f6c1e0a-3b2d-4c5e-9f1a-2b3c4d5e6f70',
      path: '/home/someone/a-folder-name-that-is-forty-three-chars-long',
      message: "Unexpected token '}' in JSON",
    }
    logger.warn('Kept', details)
    expect(output()).toContain(JSON.stringify(details))
  })

  test('describes errors, including their causes and codes', () => {
    const { logger, output } = setup()
    const cause = Object.assign(new Error('disk is full'), { code: 'ENOSPC' })
    logger.error('Write failed', { error: new Error('Could not save', { cause }) })
    expect(output()).toContain('"message":"Could not save"')
    expect(output()).toContain('"message":"disk is full"')
    expect(output()).toContain('"code":"ENOSPC"')
    expect(output()).toContain('"stack":')
  })

  test('does not throw on details that JSON cannot hold', () => {
    const { logger, output } = setup()
    const loop: Record<string, unknown> = { name: 'loop' }
    loop.self = loop
    let deep: unknown = { token: 'deep-value' }
    for (let level = 0; level < 100_000; level++) deep = [deep]
    const hostile = {
      get value(): string {
        throw new Error('getter')
      },
    }
    logger.warn('Cycle', { loop, size: 10n, bytes: Buffer.from('raw-value') })
    logger.warn('Deep', { deep })
    logger.warn('Hostile', { hostile })
    expect(output()).toContain('"self":"[circular]"')
    expect(output()).toContain('"size":"10"')
    expect(output()).toContain('"bytes":"[binary]"')
    expect(output()).not.toContain('deep-value')
    expect(output()).toContain('Hostile "[unserializable]"')
  })

  test('shows a value that is shared by two keys both times', () => {
    const { logger, output } = setup()
    const shared = { name: 'twice' }
    logger.warn('Shared', { first: shared, second: shared })
    expect(output()).toContain('{"first":{"name":"twice"},"second":{"name":"twice"}}')
  })
})
