import type { CollectionState, ClientSession, ConnectionState } from '@braskit/client-core'
import { PROTOCOL_VERSION, type DomainCommandDef, type Project } from '@braskit/contracts'
import { vi } from 'vitest'
import { createStore } from 'zustand/vanilla'

type Patch = { topic: string; change: { upsert?: Project[]; remove?: string[] } }
type Handler = (
  def: { name: string },
  input: unknown,
  server: { confirm(change: Patch['change']): void },
) => Promise<unknown>

export const NOW = '2026-12-09T10:00:00.000Z'

export function project(id: string, name: string, patch: Partial<Project> = {}): Project {
  return {
    id,
    name,
    path: `C:\\work\\${name}`,
    pathKey: `c:\\work\\${name.toLowerCase()}`,
    addedAt: NOW,
    updatedAt: NOW,
    inspection: { status: 'ok', isGitRepo: false, inspectedAt: NOW },
    ...patch,
  }
}

/**
 * A session with a projects collection that works like the real one: an optimistic change is
 * visible while the command is out, and gone when it has settled.
 */
export function fakeProjectsSession(
  initial: readonly Project[],
  options: { status?: CollectionState<Project>['status']; handler?: Handler } = {},
) {
  const base = new Map(initial.map((item) => [item.id, item]))
  const layers = new Set<Patch['change']>()
  const store = createStore<CollectionState<Project>>(() => ({
    status: options.status ?? 'ready',
    seq: 1,
    ids: [],
    byId: {},
  }))
  const publish = () => {
    const visible = new Map(base)
    for (const layer of layers) {
      for (const item of layer.upsert ?? []) visible.set(item.id, item)
      for (const id of layer.remove ?? []) visible.delete(id)
    }
    store.setState({ ids: [...visible.keys()], byId: Object.fromEntries(visible) })
  }
  publish()
  const connection = createStore<ConnectionState>(() => ({
    status: 'open',
    server: { name: 'braskit-server', version: '1.0.0' },
    protocol: PROTOCOL_VERSION,
    session: { id: 's', scopes: ['read', 'write'] },
  }))
  const calls: Array<{ name: string; input: unknown }> = []
  /** What the server confirmed: the change is part of the collection from now on. */
  function confirm(change: Patch['change']) {
    for (const item of change.upsert ?? []) base.set(item.id, item)
    for (const id of change.remove ?? []) base.delete(id)
    publish()
  }
  const dispatch = vi.fn(
    async (
      def: DomainCommandDef<unknown, unknown>,
      input: unknown,
      settings?: { optimistic?: Patch[] },
    ) => {
      const added = (settings?.optimistic ?? []).map((patch) => patch.change)
      for (const layer of added) layers.add(layer)
      publish()
      calls.push({ name: def.name, input })
      try {
        return await (options.handler?.(def, input, { confirm }) ??
          Promise.resolve({ position: 1 }))
      } finally {
        for (const layer of added) layers.delete(layer)
        publish()
      }
    },
  )
  const session = {
    connection,
    reconnectNow: vi.fn(),
    collection: () => store,
    dispatch,
  } as unknown as ClientSession
  return {
    session,
    store,
    connection,
    dispatch,
    calls,
    confirm,
  }
}
