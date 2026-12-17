import {
  AGENT_SESSIONS_COLLECTION,
  AgentSession,
  type AgentLivePatch,
  type AgentLiveSnapshot,
  type CollectionOp,
} from '@braskit/contracts'

const previewLimit = 32_000
const previewIntervalMs = 100
const previewLifetimeMs = 95_000
const empty: AgentLiveSnapshot = { turnId: null, blocks: [] }

type Preview = {
  turnId: string
  itemId: string
  text: string
  sent: number
  timer?: ReturnType<typeof setTimeout>
  expires: ReturnType<typeof setTimeout>
}

// A preview is only an in-memory current view; it never enters journal, history, or replay.
export function createAgentPreviews(publish: (sessionId: string, patch: AgentLivePatch) => void) {
  const current = new Map<string, Preview>()
  const block = ({ itemId }: Preview, text: string) => ({
    itemId,
    text,
    kind: 'assistant_text' as const,
    parentToolCallItemId: null,
  })
  function clear(sessionId: string, turnId?: string) {
    const preview = current.get(sessionId)
    if (!preview || (turnId !== undefined && turnId !== preview.turnId)) return
    clearTimeout(preview.timer)
    clearTimeout(preview.expires)
    current.delete(sessionId)
    publish(sessionId, { turnId: null, reset: true, append: [], end: [] })
  }
  function flush(sessionId: string, preview: Preview) {
    if (current.get(sessionId) !== preview || preview.sent === preview.text.length) return
    const reset = preview.sent === 0
    const next = block(preview, preview.text.slice(preview.sent))
    preview.sent = preview.text.length
    publish(sessionId, { turnId: preview.turnId, reset, append: [next], end: [] })
  }
  function coolDown(sessionId: string, preview: Preview) {
    if (current.get(sessionId) !== preview) return
    preview.timer = setTimeout(() => {
      delete preview.timer
      if (preview.sent !== preview.text.length) {
        flush(sessionId, preview)
        coolDown(sessionId, preview)
      }
    }, previewIntervalMs)
    preview.timer.unref()
  }
  return {
    snapshot(sessionId: string): AgentLiveSnapshot {
      const preview = current.get(sessionId)
      // A late subscriber will get the same prefix as current listeners, then the
      // pending append once. Never snapshot text that is still waiting to be pushed.
      return preview
        ? { turnId: preview.turnId, blocks: [block(preview, preview.text.slice(0, preview.sent))] }
        : empty
    },
    append(sessionId: string, turnId: string, itemId: string, text: string) {
      if (!text) return
      let preview = current.get(sessionId)
      if (preview && (preview.turnId !== turnId || preview.itemId !== itemId)) return
      if (!preview) {
        const expires = setTimeout(() => clear(sessionId, turnId), previewLifetimeMs)
        expires.unref()
        preview = { turnId, itemId, text: '', sent: 0, expires }
        current.set(sessionId, preview)
      }
      const room = previewLimit - preview.text.length
      if (room <= 0) return
      let bounded = text.slice(0, room)
      const last = bounded.charCodeAt(bounded.length - 1)
      if (bounded.length < text.length && last >= 0xd800 && last <= 0xdbff)
        bounded = bounded.slice(0, -1)
      preview.text += bounded
      if (!preview.timer) {
        flush(sessionId, preview)
        coolDown(sessionId, preview)
      }
    },
    clear,
    committed(ops: readonly CollectionOp[]) {
      for (const op of ops) {
        if (op.collection !== AGENT_SESSIONS_COLLECTION) continue
        if (op.op === 'remove') {
          clear(op.id)
          continue
        }
        const preview = current.get(op.entity.id)
        if (!preview) continue
        const session = AgentSession.safeParse(op.entity)
        if (
          !session.success ||
          session.data.activeTurnId !== preview.turnId ||
          session.data.stopPending ||
          session.data.status === 'interrupting'
        )
          clear(op.entity.id)
      }
    },
    close() {
      for (const sessionId of current.keys()) clear(sessionId)
    },
  }
}
export type AgentPreviews = ReturnType<typeof createAgentPreviews>
