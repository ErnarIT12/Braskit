import { expect, test } from 'vitest'
import {
  AgentLivePatch,
  AgentLiveSnapshot,
  LiveBlock,
  agentLiveTopic,
  applyAgentLivePatch,
  mergeAgentLivePatch,
} from './agent-live.ts'
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const sessionId = uuid(1)
const turnId = uuid(2)
const otherTurnId = uuid(3)
const a = uuid(10)
const b = uuid(11)
const c = uuid(12)
const limit = 200_000
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const block = (
  itemId: string,
  text: string,
  kind: 'assistant_text' | 'thinking' = 'assistant_text',
) => ({ itemId, kind, text, parentToolCallItemId: null })
const patch = (change: Partial<AgentLivePatch> = {}): AgentLivePatch => ({
  turnId,
  reset: false,
  append: [],
  end: [],
  ...change,
})
const snapshot = (blocks: AgentLiveSnapshot['blocks'] = []): AgentLiveSnapshot => ({
  turnId,
  blocks,
})
const blocks = (from: number, count: number) =>
  Array.from({ length: count }, (_, index) => block(uuid(from + index), String(from + index)))
const ids = (from: number, count: number) =>
  Array.from({ length: count }, (_, index) => uuid(from + index))
test('validates a live block', () => {
  const live = { ...block(a, 'Hi'), parentToolCallItemId: b }
  expect(LiveBlock.parse(live)).toEqual(live)
  expect(LiveBlock.parse(block(a, '', 'thinking')).kind).toBe('thinking')
  expect(LiveBlock.safeParse({ ...live, kind: 'tool_call' }).success).toBe(false)
  expect(LiveBlock.safeParse({ ...live, kind: 'notice' }).success).toBe(false)
  expect(LiveBlock.safeParse({ ...live, itemId: 'x' }).success).toBe(false)
  expect(LiveBlock.safeParse({ ...live, parentToolCallItemId: 'x' }).success).toBe(false)
  expect(LiveBlock.safeParse({ ...live, parentToolCallItemId: undefined }).success).toBe(false)
  expect(LiveBlock.safeParse({ ...live, text: 'x'.repeat(limit) }).success).toBe(true)
  expect(LiveBlock.safeParse({ ...live, text: 'x'.repeat(limit + 1) }).success).toBe(false)
})
test('bounds the blocks of a snapshot', () => {
  expect(AgentLiveSnapshot.safeParse({ turnId, blocks: blocks(100, 64) }).success).toBe(true)
  expect(AgentLiveSnapshot.safeParse({ turnId, blocks: blocks(100, 65) }).success).toBe(false)
  expect(AgentLiveSnapshot.parse({ turnId: null, blocks: [] }).turnId).toBeNull()
  expect(AgentLiveSnapshot.safeParse({ turnId: 'x', blocks: [] }).success).toBe(false)
  expect(AgentLiveSnapshot.safeParse({ turnId }).success).toBe(false)
})
test('bounds a patch', () => {
  const full = patch({ append: blocks(100, 64), end: ids(100, 64) })
  expect(AgentLivePatch.safeParse(full).success).toBe(true)
  expect(AgentLivePatch.safeParse(patch({ append: blocks(100, 65) })).success).toBe(false)
  expect(AgentLivePatch.safeParse(patch({ end: ids(100, 65) })).success).toBe(false)
  expect(AgentLivePatch.safeParse(patch({ end: ['x'] })).success).toBe(false)
  expect(AgentLivePatch.safeParse({ ...patch(), reset: undefined }).success).toBe(false)
  expect(AgentLivePatch.safeParse({ ...patch(), reset: 'yes' }).success).toBe(false)
  expect(AgentLivePatch.safeParse({ ...patch(), turnId: 'x' }).success).toBe(false)
  expect(AgentLivePatch.parse(patch({ turnId: null })).turnId).toBeNull()
})
test('declares the live topic of a session', () => {
  expect(agentLiveTopic.kind).toBe('live')
  expect([agentLiveTopic.name, agentLiveTopic.scope]).toEqual(['agent.live', 'read'])
  expect(agentLiveTopic.params.parse({ sessionId })).toEqual({ sessionId })
  expect(agentLiveTopic.params.safeParse({ sessionId, extra: 1 }).success).toBe(false)
  expect(agentLiveTopic.params.safeParse({ sessionId: 'x' }).success).toBe(false)
  expect(agentLiveTopic.params.safeParse({}).success).toBe(false)
  expect(agentLiveTopic.snapshot).toBe(AgentLiveSnapshot)
  expect(agentLiveTopic.live).toBe(AgentLivePatch)
})
test('joins the text appended to one block in order', () => {
  const merged = mergeAgentLivePatch(
    patch({ append: [block(a, 'Hel'), block(b, 'x')] }),
    patch({ append: [block(a, 'lo'), block(c, 'y')] }),
  )
  expect(merged.append).toEqual([block(a, 'Hello'), block(b, 'x'), block(c, 'y')])
  expect(merged.reset).toBe(false)
})
test('joins repeated appends of one block inside a single patch', () => {
  const merged = mergeAgentLivePatch(
    patch({ append: [block(a, 'a'), block(a, 'b')] }),
    patch({ append: [block(a, 'c')] }),
  )
  expect(merged.append).toEqual([block(a, 'abc')])
})
test('keeps the first kind and parent of a joined block', () => {
  const merged = mergeAgentLivePatch(
    patch({ append: [{ ...block(a, 'a', 'thinking'), parentToolCallItemId: b }] }),
    patch({ append: [block(a, 'b')] }),
  )
  expect(merged.append).toEqual([{ ...block(a, 'ab', 'thinking'), parentToolCallItemId: b }])
})
test('drops the older appends when the newer patch resets', () => {
  const merged = mergeAgentLivePatch(
    patch({ append: [block(a, 'old')] }),
    patch({ reset: true, append: [block(a, 'new'), block(b, 'b')] }),
  )
  expect(merged).toEqual(patch({ reset: true, append: [block(a, 'new'), block(b, 'b')] }))
})
test('keeps the reset of the older patch', () => {
  const merged = mergeAgentLivePatch(
    patch({ reset: true }),
    patch({ reset: false, append: [block(a, 'text')] }),
  )
  expect(merged.reset).toBe(true)
  expect(merged.append).toEqual([block(a, 'text')])
})
test('resets when either patch resets', () => {
  expect(mergeAgentLivePatch(patch({ reset: true }), patch({ reset: true })).reset).toBe(true)
  expect(mergeAgentLivePatch(patch(), patch({ reset: true })).reset).toBe(true)
  expect(mergeAgentLivePatch(patch(), patch()).reset).toBe(false)
})
test('unites the ended blocks without repeating one', () => {
  const merged = mergeAgentLivePatch(patch({ end: [a, b] }), patch({ end: [b, c] }))
  expect(merged.end).toEqual([a, b, c])
})
test('takes the turn of the newer patch', () => {
  expect(mergeAgentLivePatch(patch(), patch({ turnId: otherTurnId })).turnId).toBe(otherTurnId)
  expect(mergeAgentLivePatch(patch(), patch({ turnId: null })).turnId).toBeNull()
})
test('leaves its inputs unchanged', () => {
  const older = patch({ append: [block(a, 'a')], end: [b] })
  const newer = patch({ append: [block(a, 'b')], end: [c] })
  const copies = [clone(older), clone(newer)]
  mergeAgentLivePatch(older, newer)
  expect([older, newer]).toEqual(copies)
})
test('cuts a joined block at the limit without splitting a surrogate pair', () => {
  const grin = '😀'
  const cut = mergeAgentLivePatch(
    patch({ append: [block(a, 'a'.repeat(limit - 1))] }),
    patch({ append: [block(a, grin)] }),
  )
  expect(cut.append[0]?.text).toBe('a'.repeat(limit - 1))
  expect(AgentLivePatch.safeParse(cut).success).toBe(true)
  const exact = mergeAgentLivePatch(
    patch({ append: [block(a, 'a'.repeat(limit - 2))] }),
    patch({ append: [block(a, grin)] }),
  )
  expect(exact.append[0]?.text).toBe('a'.repeat(limit - 2) + grin)
})
test('keeps a joined patch within the block limit', () => {
  const merged = mergeAgentLivePatch(
    patch({ append: blocks(100, 40) }),
    patch({ append: blocks(200, 40) }),
  )
  expect(merged.append).toHaveLength(64)
  expect(merged.append[0]).toEqual(block(uuid(116), '116'))
  expect(merged.append.at(-1)).toEqual(block(uuid(239), '239'))
  expect(AgentLivePatch.safeParse(merged).success).toBe(true)
})
test('keeps at most 64 ended ids in a joined patch', () => {
  const merged = mergeAgentLivePatch(patch({ end: ids(100, 40) }), patch({ end: ids(200, 40) }))
  expect(merged.end).toHaveLength(64)
  expect(merged.end[0]).toBe(uuid(116))
  expect(merged.end.at(-1)).toBe(uuid(239))
  expect(AgentLivePatch.safeParse(merged).success).toBe(true)
})
test('drops the blocks that ended before it keeps the newest ones', () => {
  const older = patch({ append: blocks(100, 60) })
  const newer = patch({ append: blocks(200, 6), end: ids(101, 59) })
  const merged = mergeAgentLivePatch(older, newer)
  expect(merged.append).toEqual([block(uuid(100), '100'), ...blocks(200, 6)])
  expect(merged.end).toEqual(ids(101, 59))
  const expected = applyAgentLivePatch(applyAgentLivePatch(snapshot(), older), newer)
  expect(expected.blocks).toHaveLength(7)
  expect(applyAgentLivePatch(snapshot(), merged)).toEqual(expected)
})
test('drops a block that one of the patches appended and ended', () => {
  const merged = mergeAgentLivePatch(
    patch({ append: [block(a, 'a')], end: [a] }),
    patch({ append: [block(b, 'b')] }),
  )
  expect(merged.append).toEqual([block(b, 'b')])
  const reset = mergeAgentLivePatch(
    patch({ reset: true, append: [block(a, 'a')], end: [a] }),
    patch({ append: [block(b, 'b')] }),
  )
  expect(reset).toEqual(patch({ reset: true, append: [block(b, 'b')] }))
})
test('forgets what the older patch ended when the newer patch resets', () => {
  const state = snapshot([block(a, 'old')])
  const older = patch({ end: [a] })
  const newer = patch({ reset: true, append: [block(a, 'new')] })
  const merged = mergeAgentLivePatch(older, newer)
  expect(merged).toEqual(patch({ reset: true, append: [block(a, 'new')] }))
  expect(applyAgentLivePatch(state, merged).blocks).toEqual([block(a, 'new')])
  expect(applyAgentLivePatch(applyAgentLivePatch(state, older), newer).blocks).toEqual([
    block(a, 'new'),
  ])
})
test('ends nothing in a patch that resets', () => {
  const merged = mergeAgentLivePatch(patch({ end: [a] }), patch({ reset: true, end: [b] }))
  expect(merged.end).toEqual([])
  const older = mergeAgentLivePatch(patch({ reset: true, end: [a] }), patch({ end: [b] }))
  expect(older.end).toEqual([])
})
test('does not append a block that the newer patch ended', () => {
  const merged = mergeAgentLivePatch(
    patch({ append: [block(a, 'a')] }),
    patch({ reset: true, append: [block(a, 'a'), block(b, 'b')], end: [a] }),
  )
  expect(merged.append).toEqual([block(b, 'b')])
})
test('adds a block to the snapshot', () => {
  const next = applyAgentLivePatch(snapshot(), patch({ append: [block(a, 'Hi')] }))
  expect(next).toEqual(snapshot([block(a, 'Hi')]))
})
test('extends the text of an existing block', () => {
  const next = applyAgentLivePatch(
    snapshot([block(a, 'Hel', 'thinking'), block(b, 'x')]),
    patch({ append: [block(a, 'lo'), block(c, 'y')] }),
  )
  expect(next.blocks).toEqual([block(a, 'Hello', 'thinking'), block(b, 'x'), block(c, 'y')])
})
test('removes a block when it ends', () => {
  const next = applyAgentLivePatch(snapshot([block(a, 'a'), block(b, 'b')]), patch({ end: [a, c] }))
  expect(next.blocks).toEqual([block(b, 'b')])
})
test('removes a block that is appended and ended by one patch', () => {
  const next = applyAgentLivePatch(snapshot(), patch({ append: [block(a, 'a')], end: [a] }))
  expect(next.blocks).toEqual([])
})
test('clears the snapshot on reset before it appends', () => {
  const next = applyAgentLivePatch(
    snapshot([block(a, 'old')]),
    patch({ reset: true, turnId: otherTurnId, append: [block(b, 'new')] }),
  )
  expect(next).toEqual({ turnId: otherTurnId, blocks: [block(b, 'new')] })
})
test('takes the turn of the patch', () => {
  expect(applyAgentLivePatch(snapshot(), patch({ turnId: null })).turnId).toBeNull()
  expect(applyAgentLivePatch(snapshot(), patch({ turnId: otherTurnId })).turnId).toBe(otherTurnId)
})
test('leaves the snapshot and the patch unchanged', () => {
  const state = snapshot([block(a, 'a')])
  const change = patch({ append: [block(a, 'b'), block(b, 'c')], end: [c] })
  const copies = [clone(state), clone(change)]
  applyAgentLivePatch(state, change)
  expect([state, change]).toEqual(copies)
})
test('cuts the text of a block at the limit so the snapshot passes the schema', () => {
  const next = applyAgentLivePatch(
    snapshot([block(a, 'a'.repeat(limit - 1))]),
    patch({ append: [block(a, '😀'), block(b, 'b'.repeat(limit + 10))] }),
  )
  expect(next.blocks[0]?.text).toBe('a'.repeat(limit - 1))
  expect(next.blocks[1]?.text).toBe('b'.repeat(limit))
  expect(AgentLiveSnapshot.safeParse(next).success).toBe(true)
})
test('keeps the newest blocks when the snapshot would exceed its limit', () => {
  const next = applyAgentLivePatch(snapshot(blocks(100, 64)), patch({ append: [block(a, 'new')] }))
  expect(next.blocks).toHaveLength(64)
  expect(next.blocks[0]?.itemId).toBe(uuid(101))
  expect(next.blocks.at(-1)).toEqual(block(a, 'new'))
  expect(AgentLiveSnapshot.safeParse(next).success).toBe(true)
})
test('removes the ended blocks before it keeps the newest ones', () => {
  const next = applyAgentLivePatch(
    snapshot(blocks(100, 64)),
    patch({ append: [block(a, 'new')], end: [uuid(163)] }),
  )
  expect(next.blocks).toHaveLength(64)
  expect(next.blocks[0]?.itemId).toBe(uuid(100))
  expect(next.blocks.at(-1)).toEqual(block(a, 'new'))
})
const pairs = [
  [
    'older reset with an end, then append',
    patch({ reset: true, append: [block(a, 'a')], end: [a] }),
    patch({ append: [block(b, 'b')] }),
  ],
  [
    'end of the seed, then reset with the same block',
    patch({ end: [a] }),
    patch({ reset: true, append: [block(a, 'new')] }),
  ],
  [
    'older reset, then end',
    patch({ reset: true, append: [block(b, 'one'), block(c, 'two')] }),
    patch({ end: [b] }),
  ],
  [
    'reset with an end, then reset with an end',
    patch({ reset: true, append: [block(b, 'one')], end: [b] }),
    patch({ reset: true, append: [block(c, 'two')], end: [c] }),
  ],
  [
    'append and end, then append to the seed',
    patch({ append: [block(b, 'one')], end: [b] }),
    patch({ append: [block(a, 'more')] }),
  ],
  [
    'append then append',
    patch({ append: [block(a, 'x')] }),
    patch({ append: [block(a, 'y'), block(b, 'z')] }),
  ],
  ['append then end', patch({ append: [block(b, 'z')] }), patch({ end: [a, b] })],
  ['end then append', patch({ end: [a] }), patch({ append: [block(c, 'new')] })],
  [
    'reset then append',
    patch({ reset: true, append: [block(b, 'one')] }),
    patch({ append: [block(b, 'two')] }),
  ],
  [
    'append then reset',
    patch({ append: [block(b, 'one')] }),
    patch({ reset: true, append: [block(c, 'two')] }),
  ],
  ['end then reset', patch({ end: [a] }), patch({ reset: true, turnId: otherTurnId })],
  [
    'reset then reset',
    patch({ reset: true, append: [block(b, 'one')] }),
    patch({ reset: true, append: [block(c, 'two')] }),
  ],
] as const
test.each(pairs)(
  'applies a merged patch like its two patches in turn: %s',
  (_name, older, newer) => {
    const state = snapshot([block(a, 'seed')])
    const merged = mergeAgentLivePatch(older, newer)
    expect(applyAgentLivePatch(state, merged)).toEqual(
      applyAgentLivePatch(applyAgentLivePatch(state, older), newer),
    )
  },
)
