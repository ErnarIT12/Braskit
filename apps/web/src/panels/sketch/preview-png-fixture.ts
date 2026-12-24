// Two deterministic offline 20 × 17 PNGs: identical RGB pixels, one with ancillary metadata.
const CLEAN =
  'iVBORw0KGgoAAAANSUhEUgAAABQAAAARCAIAAABSJhvpAAAAGElEQVR4nGMQMXIjGzGMah7VPKp52GgGAHBFufHJnvCNAAAAAElFTkSuQmCC'
const METADATA =
  'iVBORw0KGgoAAAANSUhEUgAAABQAAAARCAIAAABSJhvpAAAADnRFWHROb3RlAFN5bnRoZXRpY7sLVC4AAAAXZVhJZlN5bnRoZXRpYyB0ZXN0IG1ldGFkYXRhmrutYQAAABhJREFUeJxjEDFyIxsxjGoe1TyqedhoBgBwRbnxyZ7wjQAAAABJRU5ErkJggg=='

export const PREVIEW_SIZE = { width: 20, height: 17 }

export function fixtureBytes(metadata = false): ArrayBuffer {
  return Uint8Array.from(atob(metadata ? METADATA : CLEAN), (c) => c.charCodeAt(0)).buffer
}

export function fixtureBlob(metadata = false): Blob {
  const bytes = fixtureBytes(metadata)
  const blob = new Blob([bytes], { type: 'image/png' })
  // Model the native encoder in jsdom, whose Blob may not have arrayBuffer.
  Object.defineProperty(blob, 'arrayBuffer', {
    configurable: true,
    value: () => Promise.resolve(bytes.slice(0)),
  })
  return blob
}

export function blobBytes(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(Error('Synthetic reader failure'))
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.readAsArrayBuffer(blob)
  })
}
