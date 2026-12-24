export const SNAPSHOT_MS = 10_000
export type Clock = { wall: number; mono: number }

export function visible(root: HTMLElement): boolean {
  if (!root.isConnected || root.ownerDocument !== window.document || root.closest('[hidden]'))
    return false
  if (window.document.visibilityState === 'hidden') return false
  if (typeof root.checkVisibility === 'function')
    return root.checkVisibility({ visibilityProperty: true })
  for (let node: HTMLElement | null = root; node; node = node.parentElement) {
    const style = getComputedStyle(node)
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse'
    )
      return false
  }
  return true
}

export function now(): Clock {
  return { wall: Date.now(), mono: performance.now() }
}

export function remaining(clock: Clock, limit = SNAPSHOT_MS) {
  const wall = Date.now() - clock.wall
  const mono = performance.now() - clock.mono
  return !Number.isFinite(wall) || !Number.isFinite(mono) || wall < 0 || mono < 0
    ? 0
    : limit - Math.max(wall, mono)
}

// A read cannot be revoked on the wire. Keep its occupancy (not its result) until the actual
// promise settles, even if the user stops following or closes and reopens the singleton panel.
function createReadGate() {
  let pending: object | null = null
  const listeners = new Set<() => void>()
  function notify() {
    for (const listener of Array.from(listeners)) {
      try {
        listener()
      } catch {
        // Observer failure cannot strand or release the physical read lease.
      }
    }
  }
  return {
    busy: () => pending !== null,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    claim(request: object) {
      if (pending) return false
      pending = request
      notify()
      return true
    },
    release(request: object) {
      if (pending !== request) return
      pending = null
      notify()
    },
  }
}
const gates = new WeakMap<object, ReturnType<typeof createReadGate>>()
export function readGate(client: object) {
  let gate = gates.get(client)
  if (!gate) {
    gate = createReadGate()
    gates.set(client, gate)
  }
  return gate
}
