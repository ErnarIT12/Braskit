import { reviewComparisonFits as textFits } from '../agent/compare-review.ts'

export const LOCAL_FILE_MAX_BYTES = 64 * 1024

export type LocalTextReadResult =
  | { kind: 'ready'; text: string }
  | { kind: 'unsupported' | 'tooLarge' | 'cancelled' }

export type LocalTextRead = {
  result: Promise<LocalTextReadResult>
  cancel(): void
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
export function readLocalText(file: File, makeReader = () => new FileReader()): LocalTextRead {
  if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > LOCAL_FILE_MAX_BYTES) {
    return { result: Promise.resolve({ kind: 'tooLarge' }), cancel() {} }
  }
  let reader: FileReader | undefined
  let finish: (value: LocalTextReadResult) => void = () => {}
  const result = new Promise<LocalTextReadResult>((resolve) => {
    let settled = false
    finish = (value) => {
      if (settled) return
      settled = true
      if (reader) reader.onload = reader.onerror = reader.onabort = null
      resolve(value)
    }
    try {
      reader = makeReader()
      const active = reader
      active.onload = () => {
        const data = active.result
        const unsupported = data === null || typeof data === 'string'
        finish(unsupported ? { kind: 'unsupported' } : decodeLocalText(data))
      }
      active.onerror = () => finish({ kind: 'unsupported' })
      active.onabort = () => finish({ kind: 'cancelled' })
      active.readAsArrayBuffer(file.slice(0, LOCAL_FILE_MAX_BYTES + 1))
    } catch {
      finish({ kind: 'unsupported' })
    }
  })
  return {
    result,
    cancel() {
      const active = reader
      reader = undefined
      if (active) active.onload = active.onerror = active.onabort = null
      finish({ kind: 'cancelled' })
      // LOADING is 1; the injected reader also works without a browser global in tests.
      if (active?.readyState === 1) active.abort()
    },
  }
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
): LocalFileBatch {
  let stopped = false
  let active: LocalTextRead | undefined
  async function run(): Promise<BatchResult> {
    if (
      !Number.isSafeInteger(chosen.length) ||
      chosen.length < 1 ||
      chosen.length > LOCAL_FILE_MAX_OPEN - open.count
    )
      return { kind: 'batchLimit' }
    const files = Array.from(chosen)
    let bytes = open.bytes
    for (const file of files) {
      if (
        !file ||
        !Number.isSafeInteger(file.size) ||
        file.size < 0 ||
        file.size > LOCAL_FILE_MAX_BYTES
      )
        return { kind: 'tooLarge' }
      bytes += file.size
    }
    if (bytes > LOCAL_FILE_TOTAL_BYTES) return { kind: 'batchLimit' }
    const ready: { name: string; size: number; text: string }[] = []
    try {
      for (const file of files) {
        active = read(file)
        const item = await active.result
        active = undefined
        if (stopped) return { kind: 'cancelled' }
        if (item.kind !== 'ready') return { kind: item.kind }
        ready.push({ name: file.name, size: file.size, text: item.text })
      }
      return { kind: 'ready', files: ready }
    } catch {
      return { kind: 'unsupported' }
    }
  }
  return {
    result: run(),
    cancel() {
      if (stopped) return
      stopped = true
      active?.cancel()
    },
  }
}
