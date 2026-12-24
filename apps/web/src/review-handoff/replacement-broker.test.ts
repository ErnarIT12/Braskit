import { expect, test, vi } from 'vitest'
import { createLocalReplacementBroker } from './replacement-broker.ts'
import { createReviewHandoff, projectChoice } from './model.ts'

function fixture() {
  const client = {}
  const broker = createLocalReplacementBroker('alpha', client)
  let live = true
  let source = true
  const mutate = vi.fn()
  const target = {
    name: '1. draft.txt',
    oldText: 'old',
    permits: () => live,
    apply: (permit: () => boolean) => {
      if (!permit() || !live) return false
      mutate()
      return true
    },
  }
  const prepare = vi.fn(() => target)
  const offer = (text = 'new') => broker.offer('alpha', client, text, () => source)
  return {
    client,
    broker,
    target,
    prepare,
    offer,
    mutate,
    setLive: (v: boolean) => {
      live = v
    },
    setSource: (v: boolean) => {
      source = v
    },
  }
}

test('requires one exact bound target and consumes a confirmed offer and target', () => {
  const f = fixture()
  expect(f.offer()).toBeNull()
  const off = f.broker.bind('alpha', f.client, f.prepare)
  expect(f.broker.offer('beta', f.client, 'new', () => true)).toBeNull()
  expect(f.broker.offer('alpha', {}, 'new', () => true)).toBeNull()
  const second = f.broker.bind('alpha', f.client, f.prepare)
  expect(f.offer()).toBeNull()
  second()
  const value = f.offer()!
  expect(value.preview).toEqual({ name: '1. draft.txt', oldText: 'old', newText: 'new' })
  expect(value.permits()).toBe(true)
  expect(f.mutate).not.toHaveBeenCalled()
  expect(value.confirm()).toBe(true)
  expect(value.confirm()).toBe(false)
  expect(value.permits()).toBe(false)
  expect(f.mutate).toHaveBeenCalledTimes(1)
  expect(f.offer()).toBeNull()
  off()
})

test('failure, cancel and new offer retire the old grant without consuming another target', () => {
  const f = fixture()
  const off = f.broker.bind('alpha', f.client, f.prepare)
  const old = f.offer()!
  const fresh = f.offer()!
  old.cancel()
  expect(old.confirm()).toBe(false)
  expect(fresh.permits()).toBe(true)
  f.setSource(false)
  expect(fresh.confirm()).toBe(false)
  f.setSource(true)
  expect(fresh.confirm()).toBe(false)
  const last = f.offer()!
  last.cancel()
  expect(last.confirm()).toBe(false)
  expect(f.offer()).not.toBeNull()
  expect(f.mutate).not.toHaveBeenCalled()
  off()
})

test('reentrant data revocation during offer or confirmation cannot mutate', () => {
  const f = fixture()
  f.broker.bind('alpha', f.client, f.prepare)
  expect(
    f.broker.offer('alpha', f.client, 'new', () => {
      f.broker.invalidate()
      return true
    }),
  ).toBeNull()
  let changed = false
  const grant = f.broker.offer('alpha', f.client, 'new', () => {
    if (changed) f.broker.invalidate()
    return true
  })!
  changed = true
  expect(grant.confirm()).toBe(false)
  expect(f.mutate).not.toHaveBeenCalled()
})

test('target must call final permit, including after a synchronous invalidation before apply', () => {
  const f = fixture()
  const off = f.broker.bind('alpha', f.client, () => ({
    ...f.target,
    apply(permit) {
      f.broker.invalidate()
      if (!permit()) return false
      f.mutate()
      return true
    },
  }))
  expect(f.offer()!.confirm()).toBe(false)
  expect(f.mutate).not.toHaveBeenCalled()
  off()
})

test('rejects invalid or ambiguous preview text and retires with project choice', () => {
  const f = fixture()
  const off = f.broker.bind('alpha', f.client, () => ({ ...f.target, name: 'C:\\file.txt' }))
  expect(f.offer()).toBeNull()
  off()
  f.broker.bind('alpha', f.client, f.prepare)
  expect(f.offer('old')).toBeNull()
  expect(f.offer('new\0')).toBeNull()
  const old = f.offer()!
  f.broker.retire()
  expect(old.confirm()).toBe(false)
  expect(f.offer()).toBeNull()
  const handoff = createReviewHandoff('alpha', f.client)
  handoff.replacement.bind('alpha', f.client, f.prepare)
  const retained = handoff.replacement.offer('alpha', f.client, 'new', () => true)!
  const choice = vi.fn()
  projectChoice(handoff, choice)('beta')
  expect(retained.confirm()).toBe(false)
  expect(choice).toHaveBeenCalledExactlyOnceWith('beta')
  expect(f.mutate).not.toHaveBeenCalled()
})

test('a later refused final guard cannot be masked by an earlier successful guard', () => {
  const f = fixture()
  f.broker.bind('alpha', f.client, () => ({
    ...f.target,
    apply(permit) {
      expect(permit()).toBe(true)
      f.broker.invalidate()
      expect(permit()).toBe(false)
      return true
    },
  }))
  expect(f.offer()!.confirm()).toBe(false)
  expect(f.mutate).not.toHaveBeenCalled()
})
