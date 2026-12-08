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
]
