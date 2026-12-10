import type { Entity, CollectionOp, CollectionDelta } from '@braskit/contracts'
export function collectDelta(
  ops: readonly CollectionOp[],
  collection: string,
  match?: (entity: Entity) => boolean,
): CollectionDelta<Entity> | null {
  const latest = new Map<string, CollectionOp>()
  for (const op of ops)
    if (op.collection === collection) latest.set(op.op === 'remove' ? op.id : op.entity.id, op)
  if (!latest.size) return null
  const delta: CollectionDelta<Entity> = { upsert: [], remove: [] }
  for (const op of latest.values())
    if (op.op === 'remove') delta.remove.push(op.id)
    else if (!match || match(op.entity)) delta.upsert.push(op.entity)
  return delta.upsert.length || delta.remove.length ? delta : null
}
