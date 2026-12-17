import { describe, expect, test, vi } from 'vitest'
import { AGENT_SESSIONS_COLLECTION } from '@braskit/contracts'
import { createAgentPreviews } from './preview.ts'

describe('ephemeral agent preview', () => {
  test('publishes immediately and snapshots only the already-sent prefix', () => {
    vi.useFakeTimers()
    const publish = vi.fn()
    const feed = createAgentPreviews(publish)
    try {
      feed.append('session', 'turn', 'item', 'first')
      feed.append('session', 'turn', 'item', ' second')
      feed.append('session', 'stale', 'stale-item', ' never')
      expect(feed.snapshot('session').blocks[0]?.text).toBe('first')
      expect(publish).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(100)
      expect(feed.snapshot('session').blocks[0]?.text).toBe('first second')
      expect(publish).toHaveBeenLastCalledWith('session', {
        turnId: 'turn',
        reset: false,
        append: [
          { itemId: 'item', kind: 'assistant_text', text: ' second', parentToolCallItemId: null },
        ],
        end: [],
      })
    } finally {
      feed.close()
      vi.useRealTimers()
    }
  })

  test('removed sessions clear pending text and the live view', () => {
    vi.useFakeTimers()
    const publish = vi.fn()
    const feed = createAgentPreviews(publish)
    try {
      feed.append('session', 'one', 'item', 'first')
      feed.append('session', 'one', 'item', 'pending')
      feed.clear('session', 'wrong-turn')
      expect(feed.snapshot('session').turnId).toBe('one')
      feed.committed([{ op: 'remove', collection: AGENT_SESSIONS_COLLECTION, id: 'session' }])
      vi.advanceTimersByTime(2_000)
      expect(feed.snapshot('session')).toEqual({ turnId: null, blocks: [] })
      expect(publish).toHaveBeenCalledTimes(2)
      expect(publish).toHaveBeenLastCalledWith('session', {
        turnId: null,
        reset: true,
        append: [],
        end: [],
      })
    } finally {
      feed.close()
      vi.useRealTimers()
    }
  })
})
