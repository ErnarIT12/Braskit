type Write = (bytes: Uint8Array, done: (error?: Error | null) => void) => void

// Application buffering is separate from the bounded OS pipes. A valid burst must
// not turn ACK+resize or rapid typing into a teardown. Invalidation drops the FIFO.
export function createTerminalOrderedWrite(options: {
  write: Write
  valid(): boolean
  failure(): void
  maxFrames: number
  maxBytes: number
}) {
  const queue: Uint8Array[] = []
  let bytes = 0
  let active: Uint8Array | undefined
  let closed = false

  function close() {
    closed = true
    queue.length = 0
    active = undefined
    bytes = 0
  }
  function fail() {
    if (closed) return
    close()
    options.failure()
  }
  function current() {
    try {
      return options.valid()
    } catch {
      return false
    }
  }
  function pump() {
    if (closed || active) return
    if (!current()) {
      fail()
      return
    }
    const next = queue.shift()
    if (!next) return
    active = next
    try {
      options.write(next, (error) => {
        if (closed || active !== next) return
        bytes -= next.byteLength
        active = undefined
        if (error) fail()
        else pump()
      })
    } catch {
      fail()
    }
  }

  return {
    close,
    push(frame: Uint8Array) {
      if (closed) return false
      if (
        !current() ||
        frame.byteLength === 0 ||
        queue.length + (active ? 1 : 0) >= options.maxFrames ||
        bytes + frame.byteLength > options.maxBytes
      ) {
        fail()
        return false
      }
      queue.push(frame)
      bytes += frame.byteLength
      pump()
      return !closed
    },
  }
}
