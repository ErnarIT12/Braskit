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
