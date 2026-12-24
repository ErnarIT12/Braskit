import { MAX_AGENT_MESSAGE_TEXT } from '@braskit/contracts'
import { describe, expect, test, vi } from 'vitest'
import {
  createHandoffAuthority,
  createReviewHandoff,
  selectedReviewText,
  textareaDisplayValue,
  validReviewHandoffText,
} from './model.ts'

describe('Review handoff', () => {
  test('gets only the exact displayed selection, with no normalization beyond the textarea', () => {
    const original = 'prefix\r\n  <b>α😀</b>\r line  \nend'
    const displayed = 'prefix\n  <b>α😀</b>\n line  \nend'
    expect(textareaDisplayValue(original)).toBe(displayed)
    expect(textareaDisplayValue(displayed)).toBe(displayed)
    expect(selectedReviewText(original, displayed, 7, displayed.length - 3)).toEqual({
      start: 7,
      end: displayed.length - 3,
      text: '  <b>α😀</b>\n line  \n',
    })
    expect(selectedReviewText(original, displayed + 'forged', 0, 1)).toBeNull()
    const pair = displayed.indexOf('😀')
    for (const [start, end] of [
      [pair, pair + 1],
      [pair + 1, pair + 2],
      [-1, 2],
      [0, 0],
      [0, 999],
      [7, 9],
      [0.5, 2],
    ])
      expect(selectedReviewText(original, displayed, start!, end!)).toBeNull()
    expect(validReviewHandoffText('x'.repeat(MAX_AGENT_MESSAGE_TEXT))).toBe(true)
    expect(validReviewHandoffText('x'.repeat(MAX_AGENT_MESSAGE_TEXT + 1))).toBe(false)
    expect(validReviewHandoffText('\0')).toBe(false)
    expect(validReviewHandoffText('\ud800')).toBe(false)
    expect(validReviewHandoffText(' \n\t')).toBe(false)
  })

  test('has no pending payload, requires exactly one destination and consumes each attempt', () => {
    const owner = {}
    const model = createReviewHandoff('project-a', owner)
    const accept = vi.fn(() => true)
    const prepare = () => accept
    expect(model.offer('project-a', owner)).toBeNull()
    const off = model.bind('project-a', owner, prepare)
    const old = model.offer('project-a', owner)!
    expect(model.offer('project-b', owner)).toBeNull()
    expect(model.offer('project-a', {})).toBeNull()
    const foreign = model.bind('project-b', owner, prepare)
    const foreignClient = model.bind('project-a', {}, prepare)
    foreign()
    foreignClient()
    expect(model.offer('project-a', owner)).not.toBeNull()
    const offDuplicate = model.bind('project-a', owner, prepare)
    expect(model.offer('project-a', owner)).toBeNull()
    offDuplicate()
    expect(old.confirm('stale', () => true)).toBe(false)
    const refused = model.offer('project-a', owner)!
    expect(refused.confirm('private', () => false)).toBe(false)
    expect(refused.confirm('private', () => true)).toBe(false)
    const bad = model.offer('project-a', owner)!
    expect(bad.confirm('\0', () => true)).toBe(false)
    expect(accept).not.toHaveBeenCalled()
    const allowed = model.offer('project-a', owner)!
    expect(allowed.confirm('  literal  ', () => true)).toBe(true)
    expect(allowed.confirm('duplicate', () => true)).toBe(false)
    expect(accept).toHaveBeenCalledExactlyOnceWith('  literal  ', expect.any(Function))
    const late = model.offer('project-a', owner)!
    off()
    model.bind('project-a', owner, prepare)
    expect(late.confirm('retired', () => true)).toBe(false)
    expect(accept).toHaveBeenCalledTimes(1)
  })

  test('rejects reentrant invalidation and checks the source before target writes', () => {
    const owner = {}
    const model = createReviewHandoff('project-a', owner)
    const accept = vi.fn(() => true)
    model.bind('project-a', owner, () => accept)
    const offer = model.offer('project-a', owner)!
    expect(
      offer.confirm('private', () => {
        model.invalidate()
        return true
      }),
    ).toBe(false)
    expect(accept).not.toHaveBeenCalled()
    const fresh = model.offer('project-a', owner)!
    expect(fresh.confirm('new', () => true)).toBe(true)
  })

  test('retiring a project invalidates old offers and prevents reentrant or later binding', () => {
    const owner = {}
    const model = createReviewHandoff('a', owner)
    const accept = vi.fn(() => true)
    const prepare = vi.fn(() => accept)
    model.bind('a', owner, prepare)
    const old = model.offer('a', owner)!
    const observed: unknown[] = []
    const onRetire = vi.fn(() => {
      observed.push(model.matches('a', owner))
      model.bind('a', owner, prepare)
      observed.push(
        model.offer('a', owner),
        old.confirm('old', () => true),
      )
    })
    model.subscribe(onRetire)
    model.retire()
    model.retire()
    const late = vi.fn()
    model.subscribe(late)
    model.invalidate()
    expect(onRetire).toHaveBeenCalledTimes(1)
    expect(observed).toEqual([false, null, false])
    expect(late).not.toHaveBeenCalled()
    expect(prepare).toHaveBeenCalledTimes(1)
    expect(accept).not.toHaveBeenCalled()
    expect(model.offer('a', owner)).toBeNull()
  })

  test('authority retires old tickets synchronously even during a connection round trip', () => {
    const owner = { root: document.createElement('div'), project: {}, connection: {} }
    let current: typeof owner | null = owner
    const model = createHandoffAuthority(() => current)
    expect(model.capture()).toBeNull()
    const stop = model.start()
    const first = model.capture()!
    expect(model.permits(first)).toBe(true)
    current = null
    model.invalidate()
    current = owner
    model.invalidate()
    expect(model.permits(first)).toBe(false)
    const second = model.capture()!
    expect(model.permits(second)).toBe(true)
    current = { ...owner, root: document.createElement('div') }
    expect(model.permits(second)).toBe(false)
    current = owner
    stop()
    expect(model.permits(second)).toBe(false)
    expect(model.capture()).toBeNull()
  })
})

test('target rechecks one-use source grant after its own external probes', () => {
  const owner = {}
  const model = createReviewHandoff('a', owner)
  let sourceLive = true
  const writes = vi.fn()
  model.bind('a', owner, () => (_text, permit) => {
    sourceLive = false
    if (!permit()) return false
    writes()
    return true
  })
  expect(model.offer('a', owner)!.confirm('literal', () => sourceLive)).toBe(false)
  expect(writes).not.toHaveBeenCalled()
})
test('target-side retirement cannot reenter a consumed offer', () => {
  const owner = {}
  const model = createReviewHandoff('a', owner)
  const writes = vi.fn()
  model.bind('a', owner, () => (_text, permit) => {
    model.invalidate()
    if (!permit()) return false
    writes()
    return true
  })
  const offer = model.offer('a', owner)!
  expect(offer.confirm('literal', () => true)).toBe(false)
  expect(offer.confirm('literal', () => true)).toBe(false)
  expect(writes).not.toHaveBeenCalled()
})

test('an observer exception cannot turn a completed local copy into a false failure', () => {
  const owner = {}
  const model = createReviewHandoff('a', owner)
  const writes = vi.fn()
  model.bind('a', owner, () => (text, permit) => {
    if (!permit()) return false
    writes(text)
    model.invalidate()
    return true
  })
  model.subscribe(() => {
    throw Error('observer failed')
  })
  const later = vi.fn()
  model.subscribe(later)
  expect(model.offer('a', owner)!.confirm('literal', () => true)).toBe(true)
  expect(writes).toHaveBeenCalledExactlyOnceWith('literal')
  expect(later).toHaveBeenCalledOnce()
})
test('throwing target preparation fails closed and authority notifies every observer', () => {
  const owner = { root: document.createElement('div'), project: {}, connection: {} }
  const model = createReviewHandoff('a', owner)
  model.bind('a', owner, () => {
    throw Error('target unavailable')
  })
  expect(model.offer('a', owner)).toBeNull()
  const authority = createHandoffAuthority(() => owner)
  authority.start()
  const ticket = authority.capture()!
  authority.subscribe(() => {
    throw Error('observer failed')
  })
  const later = vi.fn()
  authority.subscribe(later)
  authority.invalidate()
  expect(authority.permits(ticket)).toBe(false)
  expect(later).toHaveBeenCalledOnce()
})
