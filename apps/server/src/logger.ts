import { closeSync, mkdirSync, openSync, renameSync, writeSync } from 'node:fs'
import { dirname, extname } from 'node:path'
import type { Logger } from '@braskit/contracts'

const REDACTED = '[redacted]'
const SECRET_KEY = /token|authorization|secret|password|cookie/i
// Secrets quoted in free text, such as an error message that repeats a header or a login link.
// The value of a Bearer credential, wherever it stands.
const BEARER = /(\bbearer\s+)[\w.~+/=-]+/gi
// A header, with or without quotes around its name. A quoted value is cut whole, an unquoted one
// to the end of the line, because a cookie holds several pairs.
const SECRET_HEADER =
  /(["']?)\b(authorization|set-cookie|cookie)\1(\s*:\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\r\n]*)/gi
// A pair whose key ends in a secret word: access_token and refreshToken, but not tokenizer.
const SECRET_PAIR =
  /((?:token|authorization|secret|password|cookie)["']?\s*[=:]\s*["']?)(?!\[redacted\])[^\s"'&,;}]+/gi
const MAX_DEPTH = 32

function scrub(text: string): string {
  return text
    .replace(BEARER, `$1${REDACTED}`)
    .replace(SECRET_HEADER, (_, quote: string, name: string, colon: string, value: string) => {
      const mark = /^["']/.test(value) ? value.charAt(0) : ''
      return `${quote}${name}${quote}${colon}${mark}${REDACTED}${mark}`
    })
    .replace(SECRET_PAIR, `$1${REDACTED}`)
}

// A copy of the value that is safe to write: secrets removed and every part representable in JSON.
// `mask` is applied to every string.
function clean(value: unknown, parents: Set<object>, mask: (text: string) => string): unknown {
  if (typeof value === 'string') return mask(value)
  if (typeof value === 'bigint') return String(value)
  if (typeof value !== 'object' || value === null) return value
  // Bytes cannot be searched for secrets.
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return '[binary]'
  if (parents.has(value)) return '[circular]'
  if (parents.size >= MAX_DEPTH) return '[truncated]'
  parents.add(value)
  try {
    if ('toJSON' in value && typeof value.toJSON === 'function')
      return clean(value.toJSON(), parents, mask)
    if (Array.isArray(value)) return value.map((item) => clean(item, parents, mask))
    const entries = Object.entries(value)
    // The name, message, stack and cause of an error are not enumerable.
    if (value instanceof Error) {
      entries.unshift(['name', value.name], ['message', value.message], ['stack', value.stack])
      if ('cause' in value) entries.push(['cause', value.cause])
    }
    return Object.fromEntries(
      entries.map(([key, item]) => [
        mask(key),
        SECRET_KEY.test(key) ? REDACTED : clean(item, parents, mask),
      ]),
    )
  } finally {
    parents.delete(value)
  }
}

function serialize(details: Record<string, unknown>): string {
  try {
    return JSON.stringify(clean(details, new Set(), scrub))
  } catch {
    // Logging must never fail the operation that is being logged.
    return JSON.stringify('[unserializable]')
  }
}

type Log = (message: string, details?: Record<string, unknown>) => void

// A logger that also hides the one token that is in use. The patterns above find a secret by the
// word next to it. The token is known, so it is found wherever it stands: in a message, in
// details, or in the message, stack and cause of an error.
export function redactToken<L extends Logger>(logger: L, token: string): L {
  if (token === '') return logger
  const mask = (text: string) => text.replaceAll(token, REDACTED)
  const hide =
    (log: Log): Log =>
    (message, details) => {
      let safe: Record<string, unknown> | undefined
      try {
        safe = details && (clean(details, new Set(), mask) as Record<string, unknown>)
      } catch {
        safe = { details: '[unserializable]' }
      }
      log.call(logger, mask(message), safe)
    }
  const wrapped = { ...logger, warn: hide(logger.warn), error: hide(logger.error) }
  const info: unknown = Reflect.get(logger, 'info')
  if (typeof info === 'function') Reflect.set(wrapped, 'info', hide(info as Log))
  return wrapped
}

// server.log becomes server.prev.log.
function previousFile(file: string): string {
  const extension = extname(file)
  return `${file.slice(0, file.length - extension.length)}.prev${extension}`
}

export function createLogger(
  options: { stream?: NodeJS.WritableStream; file?: string } = {},
): Logger & {
  info(message: string, details?: Record<string, unknown>): void
  close(): Promise<void>
} {
  const stream = options.stream ?? process.stderr
  // The reader of the stream may go away first, and that must not end the server.
  const ignore = () => {}
  stream.on('error', ignore)
  let descriptor: number | undefined
  let file = options.file

  // Opened for the first entry: a server that is refused its data directory writes nothing,
  // so it leaves the log of the server that owns the directory alone.
  function open(path: string): number {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    try {
      renameSync(path, previousFile(path))
    } catch {
      // There is no previous log, or something holds it. Appending keeps what is there.
    }
    return openSync(path, 'a', 0o600)
  }

  function append(line: string) {
    if (file === undefined) return
    try {
      descriptor ??= open(file)
      // Synchronous, so that the entries before a crash are on disk.
      writeSync(descriptor, line)
    } catch (error) {
      file = undefined
      // A descriptor that was opened is not left behind by a failed write.
      if (descriptor !== undefined) {
        try {
          closeSync(descriptor)
        } catch {
          // Already unusable.
        }
        descriptor = undefined
      }
      write('warn', 'Could not write the log file', { error })
    }
  }

  function write(level: string, message: string, details?: Record<string, unknown>) {
    const text = scrub(message).replace(/\r?\n|\r/g, '\\n')
    const suffix = details === undefined ? '' : ' ' + serialize(details)
    const line = `${new Date().toISOString()} [${level}] ${text}${suffix}\n`
    stream.write(line)
    append(line)
  }

  return {
    info: (message, details) => write('info', message, details),
    warn: (message, details) => write('warn', message, details),
    error: (message, details) => write('error', message, details),
    close() {
      stream.removeListener('error', ignore)
      file = undefined
      if (descriptor !== undefined) closeSync(descriptor)
      descriptor = undefined
      return Promise.resolve()
    },
  }
}
