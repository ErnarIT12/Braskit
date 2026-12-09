import { z } from 'zod'
import { AgentSessionId, ItemId, TurnId } from './agents.ts'
import { defineLiveTopic } from './rpc.ts'
const MAX_TEXT = 200_000
const MAX_BLOCKS = 64
export const LiveBlock = z.object({
  itemId: ItemId,
  kind: z.enum(['assistant_text', 'thinking']),
  text: z.string().max(MAX_TEXT),
  parentToolCallItemId: ItemId.nullable(),
})
export type LiveBlock = z.infer<typeof LiveBlock>
export const AgentLiveSnapshot = z.object({
  turnId: TurnId.nullable(),
  blocks: z.array(LiveBlock).max(MAX_BLOCKS),
})
export type AgentLiveSnapshot = z.infer<typeof AgentLiveSnapshot>
export const AgentLivePatch = z.object({
  turnId: TurnId.nullable(),
  reset: z.boolean(),
  append: z.array(LiveBlock).max(MAX_BLOCKS),
  end: z.array(ItemId).max(MAX_BLOCKS),
})
export type AgentLivePatch = z.infer<typeof AgentLivePatch>
export const agentLiveTopic = defineLiveTopic({
  name: 'agent.live',
  scope: 'read',
  params: z.strictObject({ sessionId: AgentSessionId }),
  snapshot: AgentLiveSnapshot,
  live: AgentLivePatch,
})
// Cuts at the limit without leaving half of a surrogate pair at the end.
function truncate(text: string): string {
  if (text.length <= MAX_TEXT) return text
  const high = text.charCodeAt(MAX_TEXT - 1)
  return text.slice(0, high >= 0xd800 && high <= 0xdbff ? MAX_TEXT - 1 : MAX_TEXT)
}
// Adds the text of a repeated block to its first occurrence. A block keeps the
// kind and parent it was first seen with.
function joinBlocks(blocks: Iterable<LiveBlock>): LiveBlock[] {
  const joined = new Map<string, LiveBlock>()
  for (const block of blocks) {
    const known = joined.get(block.itemId)
    joined.set(block.itemId, known ? { ...known, text: known.text + block.text } : { ...block })
  }
  return [...joined.values()].map((block) => ({ ...block, text: truncate(block.text) }))
}
// Applying the result equals applying `older`, then `newer`, as long as a block
// never appears again after it ended without a reset. Blocks that ended are not
// carried in `append`, and a reset forgets everything the older patch ended.
// Only the newest blocks and ids are kept when there would be more than the
// schema allows.
export function mergeAgentLivePatch(older: AgentLivePatch, newer: AgentLivePatch): AgentLivePatch {
  const olderEnded = new Set(older.end)
  const newerEnded = new Set(newer.end)
  const carried = newer.reset ? [] : older.append.filter((block) => !olderEnded.has(block.itemId))
  const reset = older.reset || newer.reset
  return {
    turnId: newer.turnId,
    reset,
    append: joinBlocks([...carried, ...newer.append])
      .filter((block) => !newerEnded.has(block.itemId))
      .slice(-MAX_BLOCKS),
    // A reset empties the snapshot, so there is nothing left to end.
    end: reset ? [] : [...new Set([...older.end, ...newer.end])].slice(-MAX_BLOCKS),
  }
}
// The order is: reset, append, end. The text of a block is cut at the limit and
// only the newest blocks are kept, so the result always passes the schema.
export function applyAgentLivePatch(
  state: AgentLiveSnapshot,
  patch: AgentLivePatch,
): AgentLiveSnapshot {
  const ended = new Set(patch.end)
  const blocks = joinBlocks([...(patch.reset ? [] : state.blocks), ...patch.append])
  const live = blocks.filter((block) => !ended.has(block.itemId))
  return { turnId: patch.turnId, blocks: live.slice(-MAX_BLOCKS) }
}
