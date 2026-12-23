import { expect, test } from 'vitest'
import { createDraftMarkers } from './drafts.ts'

test('independent workbenches, overlapping draft owners and idempotent disposal', () => {
  const a = createDraftMarkers(),
    b = createDraftMarkers()
  expect(a.current()).toBeNull()
  const one = a.hold(),
    before = a.current()
  const two = a.hold(),
    both = a.current()
  expect(before).not.toBeNull()
  expect(both).not.toBe(before)
  expect(b.current()).toBeNull()
  one()
  const remaining = a.current()
  expect(remaining).not.toBeNull()
  expect(remaining).not.toBe(both)
  one()
  expect(a.current()).toBe(remaining)
  two()
  expect(a.current()).toBeNull()
  expect(Object.keys(both ?? {})).toEqual([])
})
