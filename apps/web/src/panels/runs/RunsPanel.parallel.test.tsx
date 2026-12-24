import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { alpha, refresh, status, setup } from './runs-test-fixture.tsx'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})
const view = () => screen.getByRole('combobox', { name: 'Run view' })
const follow = () => screen.getByRole('button', { name: /^Follow run$/ })
const worker = (name: 'A' | 'B') =>
  screen.getByRole('status', { name: new RegExp('^Worker ' + name + ' status$') })
async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

test('parallel view reads only the selected local endpoint and shows actual two positional workers', async () => {
  let response: unknown = { kind: 'active', workers: ['begin', 'awaiting'] }
  const h = setup(
    async () => ({ kind: 'none' }),
    alpha,
    true,
    async () => response,
  )
  await h.user.selectOptions(view(), 'parallel')
  expect(h.snapshots).not.toHaveBeenCalled()
  expect(h.parallelSnapshots).not.toHaveBeenCalled()
  await h.user.click(refresh())
  expect(worker('A').textContent).toBe('Instruction request')
  expect(worker('B').textContent).toBe('Awaiting your confirmation')
  expect(h.snapshots).not.toHaveBeenCalled()
  expect(h.parallelSnapshots).toHaveBeenCalledOnce()
  response = { kind: 'none' }
  await h.user.click(refresh())
  expect(status().textContent).toContain('No active pair is reported')
  expect(screen.queryByRole('status', { name: 'Worker A status' })).toBeNull()
  expect(screen.queryByRole('status', { name: 'Worker B status' })).toBeNull()
})

test('mode switch retires pending single read and shared gate blocks a parallel read until it settles', async () => {
  const pending = Promise.withResolvers<unknown>()
  const h = setup(
    () => pending.promise,
    alpha,
    true,
    async () => ({ kind: 'active', workers: ['begin', 'draining'] }),
  )
  act(() => refresh().click())
  await h.user.selectOptions(view(), 'parallel')
  expect(refresh()).toHaveProperty('disabled', true)
  expect(h.parallelSnapshots).not.toHaveBeenCalled()
  await act(async () => pending.resolve({ kind: 'active', phase: 'propose' }))
  expect(status().textContent).not.toContain('processing the proposal')
  await h.user.click(refresh())
  expect(worker('B').textContent).toContain('transport cleanup')
  expect(h.snapshots).toHaveBeenCalledOnce()
  expect(h.parallelSnapshots).toHaveBeenCalledOnce()
})

test('switching modes stops scheduled parallel Follow and never automatically starts solo monitoring', async () => {
  const h = setup(
    async () => ({ kind: 'none' }),
    alpha,
    true,
    async () => ({ kind: 'active', workers: ['begin', 'begin'] }),
  )
  vi.useFakeTimers()
  act(() => fireEvent.change(view(), { target: { value: 'parallel' } }))
  await act(async () => follow().click())
  expect(h.parallelSnapshots).toHaveBeenCalledOnce()
  expect(worker('A').textContent).toBe('Instruction request')
  act(() => fireEvent.change(view(), { target: { value: 'single' } }))
  await tick(5_000)
  expect(h.parallelSnapshots).toHaveBeenCalledOnce()
  expect(h.snapshots).not.toHaveBeenCalled()
  expect(screen.queryByRole('status', { name: 'Worker A status' })).toBeNull()
  expect(follow()).toBeTruthy()
})
