import type { CoreStorage } from './storage.ts'
function check(value: unknown): asserts value {
  if (!value) throw new Error('Storage contract assertion failed')
}
function throws(fn: () => unknown) {
  try {
    fn()
  } catch {
    return
  }
  throw new Error('Expected exception')
}
const event = { type: 'counted', stream: 'count', version: 1, data: null }
const meta = { commandId: 'one', occurredAt: 0 }
function enqueue(s: CoreStorage, ...lanes: string[]) {
  s.enqueueEffects(
    lanes.map((lane) => ({ lane, type: 'work', payload: null })),
    { now: 10 },
  )
}
export const storageContractCases: ReadonlyArray<{
  name: string
  run(storage: CoreStorage): void
}> = [
  {
    name: 'rolls back nested writes across all tables',
    run(s) {
      throws(() =>
        s.transaction(() => {
          s.appendEvents([event], meta)
          s.transaction(() => {
            s.applyOps([{ op: 'upsert', collection: 'items', entity: { id: 'a' } }])
            enqueue(s, 'a')
            s.saveReceipt({
              commandId: 'one',
              type: 'x',
              receivedAt: 0,
              outcome: 'accepted',
              position: 1,
              result: null,
            })
            throw Error('rollback')
          })
        }),
      )
      check(
        s.position() === 0 &&
          !s.findReceipt('one') &&
          !s.list('items').length &&
          s.nextEffectDueAt() === null,
      )
    },
  },
  {
    name: 'rolls back even when the outer transaction catches a nested failure',
    run(s) {
      const first = Error('first')
      let thrown: unknown
      try {
        s.transaction(() => {
          s.appendEvents([event], meta)
          s.applyOps([{ op: 'upsert', collection: 'items', entity: { id: 'a' } }])
          throws(() =>
            s.transaction(() => {
              s.applyOps([{ op: 'upsert', collection: 'items', entity: { id: 'b' } }])
              s.saveReceipt({
                commandId: 'one',
                type: 'x',
                receivedAt: 0,
                outcome: 'accepted',
                position: 1,
                result: null,
              })
              enqueue(s, 'a')
              throw first
            }),
          )
          throws(() =>
            s.transaction(() => {
              throw Error('second')
            }),
          )
        })
      } catch (error) {
        thrown = error
      }
      check(thrown === first)
      check(
        s.position() === 0 &&
          !s.list('items').length &&
          !s.findReceipt('one') &&
          s.nextEffectDueAt() === null,
      )
    },
  },
  {
    name: 'assigns consecutive journal positions',
    run(s) {
      check(s.position() === 0)
      const rows = s.appendEvents([event, event], meta)
      check(rows[0]?.position === 1 && rows[1]?.position === 2 && s.position() === 2)
    },
  },
  {
    name: 'preserves collection order and isolation',
    run(s) {
      for (const id of ['a', 'b', 'a'])
        s.applyOps([{ op: 'upsert', collection: 'items', entity: { id, key: id, n: 1 } }])
      s.applyOps([{ op: 'remove', collection: 'items', id: 'missing' }])
      check(
        s
          .list('items')
          .map((x) => x.id)
          .join() === 'a,b',
      )
      check(
        !s.get('others', 'a') &&
          s.findOne('items', 'key', 'b')?.id === 'b' &&
          !s.findOne('items', 'n', '1'),
      )
      check(s.get('items', 'a')?.key === 'a')
      s.applyOps([{ op: 'upsert', collection: 'items', entity: { id: 'a', key: 'a2' } }])
      check(s.get('items', 'a')?.key === 'a2')
      s.applyOps([{ op: 'remove', collection: 'items', id: 'b' }])
      check(
        !s.get('items', 'b') &&
          s
            .list('items')
            .map((x) => x.id)
            .join() === 'a',
      )
    },
  },
  {
    name: 'returns saved receipts',
    run(s) {
      const base = { type: 'x', receivedAt: 5 }
      s.transaction(() => {
        s.saveReceipt({
          ...base,
          commandId: 'yes',
          outcome: 'accepted',
          position: 3,
          result: { n: 1 },
        })
        s.saveReceipt({
          ...base,
          commandId: 'no',
          outcome: 'rejected',
          code: 'denied',
          message: 'Denied',
        })
      })
      const yes = s.findReceipt('yes')
      check(yes?.commandId === 'yes' && yes.type === 'x' && yes.receivedAt === 5)
      check(yes.outcome === 'accepted' && yes.position === 3)
      check(JSON.stringify(yes.result) === '{"n":1}')
      const no = s.findReceipt('no')
      check(no?.commandId === 'no' && no.type === 'x' && no.receivedAt === 5)
      check(no.outcome === 'rejected' && no.code === 'denied' && no.message === 'Denied')
      s.saveReceipt({
        ...base,
        commandId: 'other',
        type: 'y',
        outcome: 'accepted',
        position: 1,
        result: null,
      })
      s.saveReceipt({ ...base, commandId: 'also', outcome: 'accepted', position: 2, result: null })
      check(s.countAcceptedReceipts('x', 1) === 1)
      check(s.countAcceptedReceipts('x', 5) === 2)
      check(s.countAcceptedReceipts('y', 5) === 1)
      check(s.countAcceptedReceipts('absent', 5) === 0)
    },
  },
  {
    name: 'reports the earliest due lane and honors the claim limit',
    run(s) {
      for (const [lane, now] of [
        ['a', 50],
        ['b', 20],
      ] as const)
        s.enqueueEffects([{ lane, type: 'work', payload: null }], { now })
      check(s.nextEffectDueAt() === 20)
      check(s.claimEffects({ now: 50, limit: 1 }).length === 1)
    },
  },
  {
    name: 'validates lookup identifiers',
    run(s) {
      throws(() => s.findOne('items', 'a.b', 'x'))
      for (const field of ['', '1a', "a'b", 'a_b']) throws(() => s.findOne('items', field, 'x'))
      throws(() => s.applyOps([{ op: 'upsert', collection: 'Bad Name', entity: { id: 'x' } }]))
      throws(() => s.get('Bad Name', 'x'))
      throws(() => s.list('Bad Name'))
      throws(() => s.findOne('Bad Name', 'id', 'x'))
      throws(() => s.applyOps([{ op: 'remove', collection: 'Bad Name', id: 'x' }]))
    },
  },
  {
    name: 'lists rows matching every field',
    run(s) {
      const rows = [
        { id: 'a', session: 's1', state: 'queued', n: 1 },
        { id: 'b', session: 's1', state: 'sent', n: 2 },
        { id: 'c', session: 's2', state: 'queued', n: 1 },
        { id: 'd', session: 's1', state: 'queued', n: '1' },
        { id: 'e', session: 's1', state: 'queued', n: [1] },
        { id: 'f', session: 's1', state: 'queued', n: true },
      ]
      s.applyOps(rows.map((entity) => ({ op: 'upsert', collection: 'items', entity })))
      s.applyOps([
        { op: 'upsert', collection: 'others', entity: { id: 'z', session: 's1', state: 'queued' } },
      ])
      const ids = (where: Record<string, string | number>) =>
        s
          .listWhere('items', where)
          .map((x) => x.id)
          .join()
      check(ids({ session: 's1' }) === 'a,b,d,e,f')
      check(ids({ session: 's1', state: 'queued' }) === 'a,d,e,f')
      check(ids({ state: 'queued', session: 's1' }) === ids({ session: 's1', state: 'queued' }))
      check(ids({ session: 's2', state: 'sent' }) === '')
      check(ids({ session: 'missing' }) === '' && ids({ other: 'x' }) === '')
      check(ids({ n: 1 }) === 'a,c' && ids({ n: '1' }) === 'd')
      check(ids({ n: '[1]' }) === '' && ids({ n: 'true' }) === '' && ids({ n: 0 }) === '')
      check(s.listWhere('others', { session: 's1' }).length === 1)
      check(!s.listWhere('absent', { session: 's1' }).length)
      const [first] = s.listWhere('items', { id: 'a' })
      check(first)
      first.session = 'changed'
      check(s.get('items', 'a')?.session === 's1')
    },
  },
  {
    name: 'rejects unusable list filters',
    run(s) {
      s.applyOps([{ op: 'upsert', collection: 'items', entity: { id: 'a', k: 'x', seq: 1 } }])
      throws(() => s.listWhere('items', {}))
      throws(() => s.listWhere('Bad Name', { k: 'x' }))
      const injected = ["a') OR 1=1 --", 'a.b', '', '1a', 'a_b', "a'b", 'a b', 'k;', 'a'.repeat(65)]
      for (const key of injected) {
        throws(() => s.listWhere('items', { [key]: 'x' }))
        throws(() => s.listWhere('items', { k: 'x', [key]: 'x' }))
        throws(() => s.listWhere('items', { k: 'x' }, { orderBy: key, direction: 'asc', limit: 1 }))
      }
      s.listWhere('items', { ['a'.repeat(64)]: 'x' })
      s.listWhere('items', { k: 'x' }, { orderBy: 'a'.repeat(64), direction: 'asc', limit: 1 })
      throws(() =>
        s.listWhere('items', { k: 'x' }, { orderBy: 'seq; DROP', direction: 'asc', limit: 1 }),
      )
      for (const limit of [0, -1, 1001, 1.5, Number.NaN, Number.POSITIVE_INFINITY])
        throws(() => s.listWhere('items', { k: 'x' }, { orderBy: 'seq', direction: 'asc', limit }))
      for (const after of [Number.NaN, Number.POSITIVE_INFINITY])
        throws(() =>
          s.listWhere('items', { k: 'x' }, { orderBy: 'seq', direction: 'asc', limit: 1, after }),
        )
      for (const direction of ['sideways', '', 'ASC'])
        throws(() =>
          s.listWhere(
            'items',
            { k: 'x' },
            { orderBy: 'seq', direction: direction as 'asc', limit: 1 },
          ),
        )
      throws(() => s.listWhere('items', { k: Number.NaN }))
      throws(() => s.listWhere('items', { k: Number.POSITIVE_INFINITY }))
      throws(() => s.listWhere('items', { k: true as unknown as string }))
      throws(() => s.listWhere('items', { k: null as unknown as string }))
      check(s.get('items', 'a')?.k === 'x')
    },
  },
  {
    name: 'pages list results by an ordering field',
    run(s) {
      const order = [4, 1, 6, 3, 5, 2]
      for (const seq of order)
        s.applyOps([
          { op: 'upsert', collection: 'items', entity: { id: `r${seq}`, session: 's1', seq } },
        ])
      s.applyOps([
        { op: 'upsert', collection: 'items', entity: { id: 'x', session: 's2', seq: 3.5 } },
        { op: 'upsert', collection: 'items', entity: { id: 'late', session: 's1' } },
        { op: 'upsert', collection: 'items', entity: { id: 'text', session: 's1', seq: '9' } },
      ])
      const page = (
        direction: 'asc' | 'desc',
        limit: number,
        after?: number,
        where: Record<string, string | number> = { session: 's1' },
      ) =>
        s
          .listWhere('items', where, {
            orderBy: 'seq',
            direction,
            limit,
            ...(after === undefined ? {} : { after }),
          })
          .map((x) => x.id)
          .join()
      check(page('asc', 10) === 'r1,r2,r3,r4,r5,r6')
      check(page('desc', 10) === 'r6,r5,r4,r3,r2,r1')
      check(page('asc', 2) === 'r1,r2' && page('desc', 2) === 'r6,r5')
      check(page('asc', 2, 2) === 'r3,r4' && page('asc', 10, 6) === '')
      check(page('desc', 2, 5) === 'r4,r3' && page('desc', 10, 1) === '')
      check(page('asc', 10, 0) === 'r1,r2,r3,r4,r5,r6' && page('asc', 10, -5) === page('asc', 10))
      check(page('asc', 10, 2.5) === 'r3,r4,r5,r6' && page('desc', 10, 3.5) === 'r3,r2,r1')
      check(page('asc', 1, 6) === '' && page('desc', 1, 1) === '')
      check(page('asc', 10, undefined, { session: 's2' }) === 'x')
      check(page('asc', 1000) === page('asc', 10) && page('asc', 1) === 'r1')
      s.applyOps([
        { op: 'upsert', collection: 'items', entity: { id: 'r4', session: 's1', seq: 7 } },
      ])
      check(page('asc', 10) === 'r1,r2,r3,r5,r6,r4')
      for (const id of ['tieA', 'tieB'])
        s.applyOps([{ op: 'upsert', collection: 'items', entity: { id, session: 's1', seq: 20 } }])
      check(
        page('asc', 10, 10) === 'tieA,tieB' &&
          page('desc', 10, 100) === 'tieB,tieA,r4,r6,r5,r3,r2,r1',
      )
      check(page('asc', 1, 7) === 'tieA' && page('desc', 1, 100) === 'tieB')
    },
  },
  {
    name: 'returns every match without a page',
    run(s) {
      const ops = Array.from({ length: 1500 }, (_, i) => ({
        op: 'upsert' as const,
        collection: 'items',
        entity: { id: `i${i}`, session: i % 5 === 0 ? 's2' : 's1', seq: 1500 - i },
      }))
      s.applyOps(ops)
      const all = s.listWhere('items', { session: 's1' })
      check(all.length === 1200 && all[0]?.id === 'i1' && all[1199]?.id === 'i1499')
      const ordered = s.listWhere(
        'items',
        { session: 's1' },
        { orderBy: 'seq', direction: 'asc', limit: 1000 },
      )
      check(ordered.length === 1000 && ordered[0]?.id === 'i1499')
    },
  },
  {
    name: 'claims due lane heads once and releases abandoned lanes',
    run(s) {
      enqueue(s, 'a', 'a', 'b')
      check(!s.claimEffects({ now: 9, limit: 2 }).length)
      const rows = s.claimEffects({ now: 10, limit: 2 })
      check(
        rows.length === 2 &&
          rows[0]?.lane === 'a' &&
          rows[1]?.lane === 'b' &&
          rows[0].attempts === 1,
      )
      check(s.nextEffectDueAt() === null && !s.claimEffects({ now: 10, limit: 1 }).length)
      check(s.listRunningEffects().length === 2 && s.listRunningEffects().length === 2)
      s.abandonEffect(rows[0].id)
      check(s.nextEffectDueAt() === 10 && s.claimEffects({ now: 10, limit: 1 })[0]?.lane === 'a')
    },
  },
  {
    name: 'holds the lane during backoff',
    run(s) {
      enqueue(s, 'a', 'a')
      const [row] = s.claimEffects({ now: 10, limit: 1 })
      check(row)
      s.retryEffect(row.id, { nextAttemptAt: 50, error: 'again' })
      check(s.nextEffectDueAt() === 50 && !s.claimEffects({ now: 49, limit: 1 }).length)
      const [retry] = s.claimEffects({ now: 50, limit: 1 })
      check(retry?.id === row.id && retry.attempts === 2 && retry.lastError === 'again')
      s.failEffect(row.id, 'failed')
      const [next] = s.claimEffects({ now: 50, limit: 1 })
      check(next && next.id > row.id)
      s.completeEffect(next.id)
      check(s.nextEffectDueAt() === null && !s.listRunningEffects().length)
    },
  },
  {
    name: 'abandons pending effects of one namespace only',
    run(s) {
      const types = [
        ['agent:s1', 'agent.deliver'],
        ['agent:s1', 'agent.answer'],
        ['agent:s2', 'agent.deliver'],
        ['p', 'project.inspect'],
        ['x1', 'agents.deliver'],
        ['x2', 'agentx'],
        ['x3', 'agent'],
        ['x4', 'Agent.deliver'],
        ['agent:s1', 'work'],
      ] as const
      s.enqueueEffects(
        types.map(([lane, type], i) => ({ lane, type, payload: { i } })),
        { now: 10 },
      )
      const [running] = s.claimEffects({ now: 10, limit: 1 })
      check(running?.id === 1 && running.type === 'agent.deliver')
      const abandoned = s.abandonPendingEffects('agent.')
      check(abandoned.length === 2)
      check(abandoned[0]?.id === 2 && abandoned[0].type === 'agent.answer')
      check(abandoned[1]?.id === 3 && abandoned[1].type === 'agent.deliver')
      check(abandoned.every((row) => row.status === 'abandoned' && row.attempts === 0))
      check(abandoned[1]?.lane === 'agent:s2' && JSON.stringify(abandoned[1].payload) === '{"i":2}')
      check(!s.abandonPendingEffects('agent.').length)
      check(
        s
          .listRunningEffects()
          .map((row) => row.id)
          .join() === '1',
      )
      const claimed = s.claimEffects({ now: 10, limit: 20 })
      check(claimed.map((row) => row.id).join() === '4,5,6,7,8')
      s.completeEffect(1)
      check(
        s
          .claimEffects({ now: 10, limit: 20 })
          .map((row) => row.id)
          .join() === '9',
      )
      check(!s.abandonPendingEffects('work.').length)
    },
  },
  {
    name: 'abandons only pending effects and keeps their history',
    run(s) {
      s.enqueueEffects(
        ['a', 'b', 'c', 'd'].map((lane) => ({ lane, type: 'agent.deliver', payload: null })),
        { now: 10 },
      )
      const [done, failed, retried] = s.claimEffects({ now: 10, limit: 3 })
      check(done && failed && retried)
      s.completeEffect(done.id)
      s.failEffect(failed.id, 'broken')
      s.retryEffect(retried.id, { nextAttemptAt: 50, error: 'again' })
      const abandoned = s.abandonPendingEffects('agent.')
      check(abandoned.map((row) => row.id).join() === `${retried.id},4`)
      const [first] = abandoned
      check(first?.status === 'abandoned' && first.attempts === 1 && first.lastError === 'again')
      check(first.nextAttemptAt === 50 && abandoned[1]?.attempts === 0)
      check(s.nextEffectDueAt() === null && !s.claimEffects({ now: 99, limit: 9 }).length)
      check(!s.listRunningEffects().length && !s.abandonPendingEffects('agent.').length)
    },
  },
  {
    name: 'rolls back abandoned effects with their transaction',
    run(s) {
      enqueue(s, 'a')
      s.enqueueEffects([{ lane: 'b', type: 'agent.deliver', payload: null }], { now: 10 })
      throws(() =>
        s.transaction(() => {
          check(s.abandonPendingEffects('agent.').length === 1)
          throw Error('rollback')
        }),
      )
      check(s.nextEffectDueAt() === 10)
      check(s.abandonPendingEffects('agent.').length === 1)
      check(
        s
          .claimEffects({ now: 10, limit: 9 })
          .map((row) => row.type)
          .join() === 'work',
      )
    },
  },
  {
    name: 'validates the effect type prefix',
    run(s) {
      s.enqueueEffects([{ lane: 'a', type: 'agent.deliver', payload: null }], { now: 10 })
      const invalid = ['', 'agent', 'Agent.', 'agent_.', 'agent%.', "agent'.", 'agent .', '.agent.']
      for (const prefix of [...invalid, '1a.', 'a.b;', 'a'.repeat(64) + '.', 'agenté.'])
        throws(() => s.abandonPendingEffects(prefix))
      check(!s.abandonPendingEffects('a'.repeat(63) + '.').length)
      check(!s.abandonPendingEffects('agent.deliver.').length)
      check(s.abandonPendingEffects('agent.').length === 1)
    },
  },
]
