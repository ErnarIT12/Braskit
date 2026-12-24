import { reviewComparisonFits as textFits } from '../agent/compare-review.ts'

export const LOCAL_FILE_MAX_BYTES = 64 * 1024

export type LocalTextReadResult =
  | { kind: 'ready'; text: string }
  | { kind: 'unsupported' | 'tooLarge' | 'cancelled' }

export type LocalTextRead = {
  result: Promise<LocalTextReadResult>
  cancel(): void
}

const unrestricted = () => true

function permitted(check: () => boolean): boolean {
  try {
    return check()
  } catch {
    return false
  }
}

export function decodeLocalText(bytes: ArrayBuffer): LocalTextReadResult {
  if (bytes.byteLength > LOCAL_FILE_MAX_BYTES) return { kind: 'tooLarge' }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (text.includes('\0')) return { kind: 'unsupported' }
    return textFits(text) ? { kind: 'ready', text } : { kind: 'tooLarge' }
  } catch {
    return { kind: 'unsupported' }
  }
}

/** Reads only one browser-supplied File. No path, IPC, storage or network. */
export function readLocalText(
  file: File,
  makeReader = () => new FileReader(),
  permits = unrestricted,
): LocalTextRead {
  let reader: FileReader | undefined
  let settled = false
  let finish: (value: LocalTextReadResult) => void = () => {}
  function allowed(expected?: FileReader) {
    const matches = () => !settled && (!expected || reader === expected)
    return matches() && permitted(permits) && matches()
  }
  function cancel() {
    const active = reader
    reader = undefined
    if (active) active.onload = active.onerror = active.onabort = null
    finish({ kind: 'cancelled' })
    // LOADING is 1; the injected reader also works without a browser global in tests.
    if (active?.readyState === 1) active.abort()
  }
  const result = new Promise<LocalTextReadResult>((resolve) => {
    finish = (value) => {
      if (settled) return
      settled = true
      if (reader) reader.onload = reader.onerror = reader.onabort = null
      resolve(value)
    }
    try {
      if (!allowed()) return finish({ kind: 'cancelled' })
      const size = file.size
      if (!allowed()) return finish({ kind: 'cancelled' })
      if (!Number.isSafeInteger(size) || size < 0 || size > LOCAL_FILE_MAX_BYTES)
        return finish({ kind: 'tooLarge' })
      reader = makeReader()
      const active = reader
      if (!allowed(active)) return finish({ kind: 'cancelled' })
      active.onload = () => {
        if (!allowed(active)) return finish({ kind: 'cancelled' })
        try {
          const data = active.result
          if (!allowed(active)) return finish({ kind: 'cancelled' })
          const unsupported = data === null || typeof data === 'string'
          const value = unsupported ? ({ kind: 'unsupported' } as const) : decodeLocalText(data)
          finish(allowed(active) ? value : { kind: 'cancelled' })
        } catch {
          finish({ kind: allowed(active) ? 'unsupported' : 'cancelled' })
        }
      }
      active.onerror = () => finish({ kind: allowed(active) ? 'unsupported' : 'cancelled' })
      active.onabort = () => finish({ kind: 'cancelled' })
      if (!allowed(active)) return finish({ kind: 'cancelled' })
      const blob = file.slice(0, LOCAL_FILE_MAX_BYTES + 1)
      if (!allowed(active)) return finish({ kind: 'cancelled' })
      const read = active.readAsArrayBuffer
      // File slicing and reader callbacks may synchronously retire the import.
      if (!allowed(active)) return finish({ kind: 'cancelled' })
      Reflect.apply(read, active, [blob])
      if (!settled && !allowed(active)) cancel()
    } catch {
      if (allowed()) finish({ kind: 'unsupported' })
      else cancel()
    }
  })
  return { result, cancel }
}

export const LOCAL_FILE_MAX_OPEN = 6
export const LOCAL_FILE_TOTAL_BYTES = 128 * 1024

type BatchResult =
  | { kind: 'ready'; files: { name: string; size: number; text: string }[] }
  | { kind: 'unsupported' | 'tooLarge' | 'cancelled' | 'batchLimit' }
export type LocalFileBatch = { result: Promise<BatchResult>; cancel(): void }

/** Snapshot a bounded explicit selection before the input is reset; never enumerate a directory. */
export function readLocalBatch(
  chosen: ArrayLike<File>,
  open: { count: number; bytes: number },
  read = readLocalText,
  permits = unrestricted,
): LocalFileBatch {
  let stopped = false
  let active: LocalTextRead | undefined
  const allowed = () => !stopped && permitted(permits) && !stopped
  function cancelActive() {
    const task = active
    active = undefined
    task?.cancel()
  }
  async function run(): Promise<BatchResult> {
    try {
      if (!allowed()) return { kind: 'cancelled' }
      const count = chosen.length
      if (!allowed()) return { kind: 'cancelled' }
      if (!Number.isSafeInteger(count) || count < 1 || count > LOCAL_FILE_MAX_OPEN - open.count)
        return { kind: 'batchLimit' }
      const files: { file: File; name: string; size: number }[] = []
      let bytes = open.bytes
      for (let i = 0; i < count; i++) {
        const file = chosen[i]
        if (!allowed()) return { kind: 'cancelled' }
        if (!file) return { kind: 'tooLarge' }
        const size = file.size
        if (!allowed()) return { kind: 'cancelled' }
        if (!Number.isSafeInteger(size) || size < 0 || size > LOCAL_FILE_MAX_BYTES)
          return { kind: 'tooLarge' }
        bytes += size
        if (bytes > LOCAL_FILE_TOTAL_BYTES) return { kind: 'batchLimit' }
        const name = file.name
        if (!allowed()) return { kind: 'cancelled' }
        if (typeof name !== 'string') return { kind: 'unsupported' }
        files.push({ file, name, size })
      }
      const ready: { name: string; size: number; text: string }[] = []
      for (const { file, name, size } of files) {
        if (!allowed()) return { kind: 'cancelled' }
        const task = read(file, undefined, allowed)
        active = task
        if (!allowed()) {
          cancelActive()
          return { kind: 'cancelled' }
        }
        const item = await task.result
        active = undefined
        if (!allowed()) return { kind: 'cancelled' }
        const kind = item.kind
        if (!allowed()) return { kind: 'cancelled' }
        if (kind !== 'ready') return { kind }
        const text = item.text
        if (!allowed()) return { kind: 'cancelled' }
        ready.push({ name, size, text })
      }
      return { kind: 'ready', files: ready }
    } catch {
      cancelActive()
      return { kind: allowed() ? 'unsupported' : 'cancelled' }
    }
  }
  return {
    result: run(),
    cancel() {
      if (stopped) return
      stopped = true
      cancelActive()
    },
  }
}
