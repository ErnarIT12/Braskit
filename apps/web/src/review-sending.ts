export type SendingSnapshot = Readonly<{ paused: boolean }>

// One controller per mounted application. No identity, draft, credential, storage or provider call.
export function createReviewSendingControl() {
  let current: SendingSnapshot = Object.freeze({ paused: false })
  const listeners = new Set<() => void>()
  return {
    snapshot: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    setPaused(paused: boolean) {
      if (paused === current.paused) return
      current = Object.freeze({ paused })
      for (const listener of listeners) listener()
    },
    permits(origin: SendingSnapshot) {
      return origin === current && !current.paused
    },
  }
}
