import type { GitHubBridge, GitHubItem, GitHubChecksResult } from '@braskit/contracts'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { z } from 'zod'
import type { View } from './shortlist.ts'

const statuses = ['queued', 'in_progress', 'completed', 'waiting', 'requested', 'pending'] as const
const conclusions = [
  'success',
  'failure',
  'neutral',
  'cancelled',
  'skipped',
  'timed_out',
  'action_required',
  'stale',
  'startup_failure',
] as const
const errors = [
  'invalid',
  'notPublic',
  'rateLimited',
  'network',
  'unavailable',
  'busy',
  'budget',
  'notApproved',
  'needsMain',
  'staleHead',
  'unverifiedPage',
] as const
const check = z
  .object({
    id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    name: z
      .string()
      .min(1)
      .max(160)
      .refine(
        (value) =>
          value.isWellFormed() && !/[\p{Cc}\p{Cf}]/u.test(value) && value.trim().length > 0,
      ),
    status: z.enum(statuses),
    conclusion: z.enum(conclusions).nullable(),
  })
  .strict()
const resultSchema = z.union([
  z
    .object({
      kind: z.literal('ready'),
      headSha: z.string().regex(/^[0-9a-f]{40}$/),
      items: z.array(check).max(10),
      total: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      capped: z.boolean(),
    })
    .strict(),
  z.object({ kind: z.enum(errors) }).strict(),
])
export function parseChecks(value: unknown): GitHubChecksResult {
  const parsed = resultSchema.safeParse(value)
  if (!parsed.success) return { kind: 'unavailable' }
  const result = parsed.data
  if (result.kind !== 'ready') return result
  if (
    result.items.length !== Math.min(result.total, 10) ||
    result.capped !== result.total > 10 ||
    new Set(result.items.map((item) => item.id)).size !== result.items.length ||
    result.items.some((item) => (item.status === 'completed') !== (item.conclusion !== null))
  )
    return { kind: 'unavailable' }
  return result
}
type Ticket = { owner: object; page: View; item: GitHubItem; requestId: string }
export type ChecksView = { ticket: Ticket; result: GitHubChecksResult | null }

export function useGitHubChecks(bridge: GitHubBridge, scope: object) {
  const active = useRef<Ticket | null>(null),
    held = useRef<Ticket | null>(null),
    blocked = useRef<View | null>(null)
  const [busy, setBusy] = useState(false),
    [view, setView] = useState<ChecksView | null>(null)
  const retire = useCallback(
    (dropPage = false) => {
      const old = held.current
      held.current = null
      if (dropPage) blocked.current = null
      setView(null)
      if (old && active.current === old) void bridge.cancel(old.requestId).catch(() => {})
    },
    [bridge],
  )
  useLayoutEffect(() => {
    retire(true)
    return () => {
      const old = held.current
      held.current = null
      blocked.current = null
      if (old && active.current === old) void bridge.cancel(old.requestId).catch(() => {})
    }
  }, [scope, bridge, retire])
  async function start(
    page: View,
    item: GitHubItem,
    source: HTMLButtonElement,
    permitted: () => boolean,
    onPrivate: () => void,
  ) {
    const pageRequestId = page.pageRequestId
    if (!pageRequestId || active.current || blocked.current === page) return
    const ticket = { owner: scope, page, item, requestId: crypto.randomUUID() }
    active.current = ticket
    let displayed = false
    const allowed = () => {
      try {
        return (
          active.current === ticket &&
          permitted() &&
          active.current === ticket &&
          blocked.current !== page
        )
      } catch {
        return false
      }
    }
    const live = () => held.current === ticket && allowed() && held.current === ticket
    try {
      if (source.disabled || !allowed()) return
      const send = bridge.readChecks
      if (typeof send !== 'function' || !allowed()) return
      held.current = ticket
      setBusy(true)
      setView({ ticket, result: null })
      const request = { requestId: ticket.requestId, pageRequestId, pullNumber: item.number }
      if (!live()) return
      const result = parseChecks(await Reflect.apply(send, bridge, [request]))
      if (!live()) return
      if (result.kind === 'notPublic') {
        onPrivate()
        return
      }
      if (result.kind === 'staleHead' || result.kind === 'unverifiedPage') blocked.current = page
      setView({ ticket, result })
      displayed = true
    } catch {
      if (live()) {
        setView({ ticket, result: { kind: 'unavailable' } })
        displayed = true
      }
    } finally {
      if (held.current === ticket && !displayed) {
        held.current = null
        setView(null)
      }
      if (active.current === ticket) {
        active.current = null
        setBusy(false)
      }
    }
  }
  return {
    busy,
    busyNow: () => active.current !== null,
    canInspect: (page: View) => blocked.current !== page,
    view,
    retire,
    close: (shown: ChecksView) => {
      if (held.current === shown.ticket) retire()
    },
    start,
  }
}
