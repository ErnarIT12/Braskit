import type { PanelWindowLocation } from '@braskit/workbench'
import { act, renderHook } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { useReviewSendOrigin } from './review-send-origin.ts'
import { createReviewSendingControl } from './review-sending.ts'

test('pause invalidates old requests even on immediate resume, until a fresh action in this window', () => {
  const a = createReviewSendingControl(),
    b = createReviewSendingControl(),
    old = a.snapshot(),
    listener = vi.fn()
  const off = a.subscribe(listener)
  expect(a.permits(old)).toBe(true)
  a.setPaused(false)
  expect(a.snapshot()).toBe(old)
  a.setPaused(true)
  const paused = a.snapshot()
  a.setPaused(true)
  expect(a.permits(paused)).toBe(false)
  expect(a.permits(old)).toBe(false)
  a.setPaused(false)
  expect(a.permits(old)).toBe(false)
  expect(a.permits(paused)).toBe(false)
  expect(a.permits(a.snapshot())).toBe(true)
  expect(a.permits(b.snapshot())).toBe(false)
  expect(b.snapshot().paused).toBe(false)
  expect(listener).toHaveBeenCalledTimes(2)
  off()
  a.setPaused(true)
  expect(listener).toHaveBeenCalledTimes(2)
})

test('a known dock is required and reappearing after unknown, moving or unmount cannot revive its old authority', () => {
  type Props = { host: PanelWindowLocation | undefined }
  let popped = false
  const callbacks = new Set<(outside: boolean) => void>()
  const host: PanelWindowLocation = {
    isPoppedOut: () => popped,
    onChange(fn) {
      callbacks.add(fn)
      return () => void callbacks.delete(fn)
    },
  }
  const initialProps: Props = { host: undefined }
  const { result, rerender, unmount } = renderHook(({ host }: Props) => useReviewSendOrigin(host), {
    initialProps,
  })
  expect(result.current.outside).toBe(true)
  expect(result.current.permits()).toBe(false)
  rerender({ host })
  const first = result.current
  expect(first.outside).toBe(false)
  expect(first.permits()).toBe(true)
  const obsoleteCallbacks = [...callbacks]
  act(() => {
    popped = true
    // The current host may report a move before React has committed the new view.
    expect(first.permits()).toBe(false)
    for (const fn of callbacks) fn(true)
    popped = false
    for (const fn of callbacks) fn(false)
    expect(first.permits()).toBe(false)
  })
  const next = result.current
  expect(next.outside).toBe(false)
  expect(next.permits()).toBe(true)
  rerender({ host: undefined })
  expect(next.permits()).toBe(false)
  expect(result.current.outside).toBe(true)
  expect(result.current.permits()).toBe(false)
  act(() => {
    for (const fn of obsoleteCallbacks) fn(false)
  })
  expect(result.current.outside).toBe(true)
  expect(result.current.permits()).toBe(false)
  rerender({ host })
  const last = result.current
  expect(last.permits()).toBe(true)
  expect(first.permits()).toBe(false)
  expect(next.permits()).toBe(false)
  unmount()
  expect(last.permits()).toBe(false)
  expect(callbacks.size).toBe(0)
})
