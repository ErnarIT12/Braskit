import { closeSync, mkdirSync, openSync, renameSync, writeSync } from 'node:fs'
import { dirname, extname } from 'node:path'
import type { Logger } from '@braskit/contracts'

const REDACTED = '[redacted]'
const SECRET_KEY = /token|authorization|secret|password|cookie|api[-_]?key|credential/i
// Secrets quoted in free text, such as an error message that repeats a header or a login link.
// The value of a Bearer credential, wherever it stands.
const BEARER = /(\bbearer\s+)[\w.~+/=-]+/gi
// A header, with or without quotes around its name. A quoted value is cut whole, an unquoted one
// to the end of the line, because a cookie holds several pairs.
const SECRET_HEADER =
  /(["']?)\b(authorization|set-cookie|cookie)\1(\s*:\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\r\n]*)/gi
// The name of a pair and its separator, with or without quotes around the name. The name starts
// where an identifier starts, so a long identifier is read once, and it does not include the value:
// the value is read only when the name is secret, and then the search goes on after it.
const PAIR_NAME = /(["']?)((?<![A-Za-z0-9_.-])[A-Za-z0-9_.-]+)\1(\s*[=:]\s*)/g
// The value of a pair that is not quoted.
const BARE_VALUE = /[^\s"'&,;}]*/y
// What can follow the closing quote of a value.
const AFTER_VALUE = /[\s,;&})\].:>|]|\/>|$/y
const REST_OF_LINE = /[^\r\n]*/y
// A name that can be secret at all, which is cheaper to find out than its words.
const SECRET_HINT = /token|authorization|secret|password|cookie|credential|api/i
// A key of the Anthropic API, which is recognisable without a name next to it.
const API_KEY = /sk-ant-[A-Za-z0-9_-]{8,}/g
// Words that make the value of a pair secret. The name is split on underscores, hyphens and
// camelCase, so access_token and aws_secret_access_key are found and tokenizer is not.
const SECRET_WORDS = new Set([
  'token',
  'authorization',
  'secret',
  'password',
  'cookie',
  'credential',
  'credentials',
  'apikey',
])
const MAX_DEPTH = 32

// The words of a name, split on anything that is not a letter or a digit, on camelCase and after
// an acronym: APIToken is api and token. One pass, because a name can be long.
function words(name: string): string[] {
  const upper = (code: number) => code >= 65 && code <= 90
  const lower = (code: number) => code >= 97 && code <= 122
  const digit = (code: number) => code >= 48 && code <= 57
  const parts: string[] = []
  let start = 0
  const flush = (end: number) => {
    if (end > start) parts.push(name.slice(start, end).toLowerCase())
  }
  for (let index = 0; index < name.length; index++) {
    const code = name.charCodeAt(index)
    if (!upper(code) && !lower(code) && !digit(code)) {
      flush(index)
      start = index + 1
      continue
    }
    if (index === start || !upper(code)) continue
    const before = name.charCodeAt(index - 1)
    // A capital after a lowercase letter or a digit, or the last capital of an acronym that is
    // followed by a lowercase letter.
    if (lower(before) || digit(before) || (upper(before) && lower(name.charCodeAt(index + 1)))) {
      flush(index)
      start = index
    }
  }
  flush(name.length)
  return parts
}

function namesSecret(name: string): boolean {
  if (!SECRET_HINT.test(name)) return false
  const parts = words(name)
  return parts.some(
    (word, index) => SECRET_WORDS.has(word) || (word === 'api' && parts[index + 1] === 'key'),
  )
}

// Where the value that starts at `start` ends. A quoted value runs to the matching quote that is
// not escaped, or to the end of the line when there is none. A quote with text glued to it opens
// something rather than closes the value, as after "Enter password:" in a JSON string, so then the
// value runs to the end of the line too.
function valueEnd(text: string, start: number): { end: number; mark: string; closed: boolean } {
  const mark = text.charAt(start)
  if (mark !== '"' && mark !== "'") {
    BARE_VALUE.lastIndex = start
    BARE_VALUE.exec(text)
    return { end: BARE_VALUE.lastIndex, mark: '', closed: false }
  }
  let index = start + 1
  while (index < text.length) {
    const char = text.charAt(index)
    if (char === '\n' || char === '\r') break
    if (char === mark) {
      AFTER_VALUE.lastIndex = index + 1
      if (AFTER_VALUE.test(text)) return { end: index + 1, mark, closed: true }
      REST_OF_LINE.lastIndex = index
      REST_OF_LINE.test(text)
      return { end: REST_OF_LINE.lastIndex, mark, closed: false }
    }
    // An escaped character is part of the value, but a line break is not.
    const next = text.charAt(index + 1)
    index += char === '\\' && next !== '\n' && next !== '\r' ? 2 : 1
  }
  return { end: Math.min(index, text.length), mark, closed: false }
}

// One pass over the separators. A name is read forward from where an identifier starts and the
// value only when the name is secret, so every character is looked at a constant number of times.
function redactPairs(text: string): string {
  const pattern = new RegExp(PAIR_NAME.source, PAIR_NAME.flags)
  let output = ''
  let copied = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    // An ordinary label can come before a secret, as in "failed: ANTHROPIC_API_KEY=abc", so the
    // search goes on right after its separator.
    if (!namesSecret(match[2] ?? '')) continue
    const start = match.index + match[0].length
    const { end, mark, closed } = valueEnd(text, start)
    pattern.lastIndex = end
    const inner = text.slice(start + mark.length, closed ? end - 1 : end)
    // A value that is already hidden, or that is empty, is left as it is.
    if (inner === '' || inner === REDACTED) continue
    output += `${text.slice(copied, start)}${mark}${REDACTED}${closed ? mark : ''}`
    copied = end
  }
  return output + text.slice(copied)
}

function scrub(text: string): string {
  return redactPairs(
    text
      .replace(BEARER, `$1${REDACTED}`)
      .replace(SECRET_HEADER, (_, quote: string, name: string, colon: string, value: string) => {
        const mark = /^["']/.test(value) ? value.charAt(0) : ''
        return `${quote}${name}${quote}${colon}${mark}${REDACTED}${mark}`
      })
      .replace(API_KEY, REDACTED),
  )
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
