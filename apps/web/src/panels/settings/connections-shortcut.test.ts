import { expect, test, vi } from 'vitest'
import { createConnectionsShortcut } from './connections-shortcut.ts'

test('reveals an existing or newly mounted target exactly once after navigation', () => {
  const route = createConnectionsShortcut(() => 10)
  const events: string[] = []
  const old = route.bind(() => events.push('old'))
  expect(events).toEqual([])
  route.open(() => events.push('open'))
  old()
  const next = vi.fn(() => {
    events.push('new')
  })
  route.open(() => {
    route.bind(next)
    events.push('mount')
  })
  expect(events).toEqual(['open', 'old', 'mount', 'new'])
  old() // reconnecting an older view cannot unregister a newly mounted heading
  route.open(() => events.push('repeat'))
  expect(events).toEqual(['open', 'old', 'mount', 'new', 'repeat', 'new'])
})

test('an ordinary later mount, a failed open or another workbench cannot steal focus', () => {
  let now = 10
  const route = createConnectionsShortcut(() => now)
  const focus = vi.fn()
  route.open(() => {})
  now += 1100
  const off = route.bind(focus)
  off()
  expect(() =>
    route.open(() => {
      throw new Error('closed')
    }),
  ).toThrow('closed')
  route.bind(focus)
  createConnectionsShortcut(() => now).bind(focus)
  expect(focus).not.toHaveBeenCalled()
})
