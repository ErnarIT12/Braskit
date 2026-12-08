import type { Entity, CollectionSnapshot, CollectionDelta, RpcError } from '@braskit/contracts'
import { createStore, type StoreApi } from 'zustand/vanilla'
export type CollectionState<E> = {
  status: 'loading' | 'ready' | 'stale' | 'error'
  seq: number
  ids: readonly string[]
  byId: Readonly<Record<string, E>>
  error?: RpcError
}
export type CollectionStore<E> = StoreApi<CollectionState<E>>
export const selectIds = <E>(state: CollectionState<E>) => state.ids
export const selectEntity =
  (id: string) =>
  <E>(state: CollectionState<E>): E | undefined =>
    state.byId[id]
export function createCollection<E extends Entity>() {
  const base = new Map<string, E>()
  const store = createStore<CollectionState<E>>(() => ({
    status: 'loading',
    seq: 0,
    ids: [],
    byId: Object.create(null) as Record<string, E>,
  }))
  function publish(seq: number) {
    const order = [...base.keys()]
    const previous = store.getState().ids
    const ids =
      previous.length === order.length && previous.every((id, index) => id === order[index])
        ? previous
        : order
    const byId: Record<string, E> = Object.create(null) as Record<string, E>
    for (const [id, value] of base) byId[id] = value
    store.setState({ status: 'ready', seq, ids, byId }, true)
  }
  return {
    store,
    snapshot({ items }: CollectionSnapshot<E>, seq: number) {
      base.clear()
      for (const item of items) base.set(item.id, item)
      publish(seq)
    },
    delta(change: CollectionDelta<E>, seq: number) {
      for (const item of change.upsert) base.set(item.id, item)
      for (const id of change.remove) base.delete(id)
      publish(seq)
    },
  }
}
