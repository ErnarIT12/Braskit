import { act, cleanup, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { projectChoice } from '../../review-handoff/model.ts'
import { project } from '../projects/fake-session.ts'
import { alpha, beta, refresh, status, setup } from './runs-test-fixture.tsx'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const follow = () => screen.getByRole('button', { name: 'Follow run', exact: true })
const stop = () => screen.getByRole('button', { name: 'Stop following', exact: true })
async function click(control: HTMLElement) {
  await act(async () => control.click())
}
async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

test('Follow is explicit, checks only the current project after each settled local read, and stops', async () => {
  let data: unknown = { kind: 'none' }
  const h = setup(async () => data)
  vi.useFakeTimers()
  await tick(5_000)
  expect(h.snapshots).not.toHaveBeenCalled()
  await click(follow())
  expect(h.snapshots).toHaveBeenCalledOnce()
  expect(refresh()).toHaveProperty('disabled', true)
  expect(status().textContent).toContain('No active run is reported')
  data = { kind: 'active', phase: 'awaiting' }
  await tick(999)
  expect(h.snapshots).toHaveBeenCalledOnce()
  await tick(1)
  expect(h.snapshots).toHaveBeenCalledTimes(2)
  expect(status().textContent).toContain('waiting for your Continue action')
  expect(h.container.querySelector('[aria-current="step"]')?.textContent).toBe('Your confirmation')
  data = { kind: 'draining' }
  await tick(1_000)
  expect(h.snapshots).toHaveBeenCalledTimes(3)
  expect(status().textContent).toContain('transport cleanup')
  await click(stop())
  expect(status().textContent).toContain('Following stopped')
  expect(h.container.querySelector('[aria-current="step"]')).toBeNull()
  await tick(5_000)
  expect(h.snapshots).toHaveBeenCalledTimes(3)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('stopping a pending read does not release its slot or let its late reply repaint or restart', async () => {
  const pending = Promise.withResolvers<unknown>()
  let response = () => pending.promise
  const h = setup(() => response())
  vi.useFakeTimers()
  await click(follow())
  await tick(5_000)
  expect(h.snapshots).toHaveBeenCalledOnce()
  await click(stop())
  expect(status().textContent).toContain('Following stopped')
  expect(refresh()).toHaveProperty('disabled', true)
  expect(follow()).toHaveProperty('disabled', true)
  await click(refresh())
  await click(follow())
  expect(h.snapshots).toHaveBeenCalledOnce()
  await act(async () => pending.resolve({ kind: 'active', phase: 'begin' }))
  await tick(2_000)
  expect(status().textContent).not.toContain('processing the instruction')
  expect(h.snapshots).toHaveBeenCalledOnce()
  expect(refresh()).toHaveProperty('disabled', false)
  response = async () => ({ kind: 'none' })
  await click(refresh())
  expect(status().textContent).toContain('No active run')
  expect(h.snapshots).toHaveBeenCalledTimes(2)
  await tick(3_000)
  expect(h.snapshots).toHaveBeenCalledTimes(2)
})

test('a pending status read never overlaps; interval starts at settlement rather than dispatch', async () => {
  const pending = Promise.withResolvers<unknown>()
  let response = () => pending.promise
  const h = setup(() => response())
  vi.useFakeTimers()
  await click(follow())
  await tick(4_000)
  expect(h.snapshots).toHaveBeenCalledOnce()
  response = async () => ({ kind: 'none' })
  await act(async () => pending.resolve({ kind: 'active', phase: 'begin' }))
  expect(status().textContent).toContain('processing the instruction')
  await tick(999)
  expect(h.snapshots).toHaveBeenCalledOnce()
  await tick(1)
  expect(h.snapshots).toHaveBeenCalledTimes(2)
  await click(stop())
})

test.each(['reject', 'malformed', 'unavailable'] as const)(
  'following terminates on %s without an automatic retry',
  async (failure) => {
    const h = setup(async () => {
      if (failure === 'reject') throw Error('synthetic status failure')
      if (failure === 'malformed')
        return { kind: 'active', phase: 'begin', text: 'PRIVATE_FIXTURE' }
      return { kind: 'unavailable' }
    })
    vi.useFakeTimers()
    await click(follow())
    expect(status().textContent).toContain('Run status is unavailable.')
    expect(h.container.textContent).not.toContain('PRIVATE_FIXTURE')
    expect(follow()).toBeTruthy()
    await tick(5_000)
    expect(h.snapshots).toHaveBeenCalledOnce()
  },
)

test('follow has a finite two-minute/120-reads lease, never automatically resumes', async () => {
  const h = setup(async () => ({ kind: 'none' }))
  vi.useFakeTimers()
  await click(follow())
  await tick(120_000)
  expect(h.snapshots.mock.calls.length).toBeGreaterThan(1)
  expect(h.snapshots.mock.calls.length).toBeLessThanOrEqual(120)
  expect(follow()).toBeTruthy()
  const count = h.snapshots.mock.calls.length
  await tick(5_000)
  expect(h.snapshots).toHaveBeenCalledTimes(count)
})

test('a slow or stale first response ends following and never queues another read', async () => {
  const pending = Promise.withResolvers<unknown>()
  const h = setup(() => pending.promise)
  vi.useFakeTimers()
  await click(follow())
  await tick(11_000)
  await act(async () => pending.resolve({ kind: 'active', phase: 'begin' }))
  expect(follow()).toBeTruthy()
  expect(status().textContent).not.toContain('processing the instruction')
  await tick(5_000)
  expect(h.snapshots).toHaveBeenCalledOnce()
})

test.each([
  'project',
  'registration',
  'connection',
  'dock',
  'panel visibility',
  'visibility',
  'blur',
  'focus',
  'pagehide',
  'pageshow',
  'close',
] as const)(
  'following is irrevocably retired by %s even while a read is pending',
  async (event) => {
    const pending = Promise.withResolvers<unknown>()
    const h = setup(() => pending.promise)
    vi.useFakeTimers()
    await click(follow())
    const link = h.connection.getState()
    act(() => {
      if (event === 'project') projectChoice(h.broker, () => {})(beta)
      else if (event === 'registration') {
        h.confirm({ remove: [alpha] })
        h.confirm({ upsert: [project(alpha, 'Alpha workspace')] })
      } else if (event === 'connection') {
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(link, true)
      } else if (event === 'dock') {
        h.move(true)
        h.move(false)
      } else if (event === 'panel visibility') {
        h.show(false)
        h.show(true)
      } else if (event === 'visibility') {
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
        document.dispatchEvent(new Event('visibilitychange'))
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
        document.dispatchEvent(new Event('visibilitychange'))
      } else if (event === 'close') h.unmount()
      else window.dispatchEvent(new Event(event))
    })
    await act(async () => pending.resolve({ kind: 'active', phase: 'propose' }))
    await tick(5_000)
    expect(h.snapshots).toHaveBeenCalledOnce()
    if (event !== 'close') {
      expect(status().textContent).not.toContain('processing the proposal')
      expect(follow()).toBeTruthy()
    }
  },
)

test('closing and reopening Runs on the same client cannot overlap the old unresolved read', async () => {
  const pending = Promise.withResolvers<unknown>()
  let response = () => pending.promise
  const h = setup(() => response())
  vi.useFakeTimers()
  await click(follow())
  h.remount()
  expect(follow()).toHaveProperty('disabled', true)
  expect(refresh()).toHaveProperty('disabled', true)
  await click(follow())
  expect(h.snapshots).toHaveBeenCalledOnce()
  await act(async () => pending.resolve({ kind: 'active', phase: 'propose' }))
  await tick(2_000)
  expect(status().textContent).not.toContain('processing the proposal')
  expect(h.snapshots).toHaveBeenCalledOnce()
  response = async () => ({ kind: 'none' })
  await click(follow())
  expect(h.snapshots).toHaveBeenCalledTimes(2)
  await click(stop())
})

test('the old visible Follow button cannot rearm during a hidden-visible host ABA', async () => {
  const h = setup(async () => ({ kind: 'none' }))
  vi.useFakeTimers()
  const old = follow()
  act(() => {
    h.show(false)
    h.show(true)
    if (old.isConnected) expect(old).toHaveProperty('disabled', false)
    old.click()
  })
  expect(h.snapshots).not.toHaveBeenCalled()
  expect(old.isConnected).toBe(false)
  await click(follow())
  expect(h.snapshots).toHaveBeenCalledOnce()
  await click(stop())
})

test('Follow fails closed without a host visibility proof while explicit manual refresh works', async () => {
  const h = setup(async () => ({ kind: 'none' }), alpha, false)
  expect(follow()).toHaveProperty('disabled', true)
  await h.user.click(follow())
  expect(h.snapshots).not.toHaveBeenCalled()
  await h.user.click(refresh())
  expect(h.snapshots).toHaveBeenCalledOnce()
  await screen.findByText(/No active run is reported/)
})

test('wall clock rollback cannot extend the original Follow lease', async () => {
  const h = setup(async () => ({ kind: 'active', phase: 'begin' }))
  vi.useFakeTimers()
  await click(follow())
  const old = Date.now()
  vi.setSystemTime(old - 5_000)
  await tick(1_000)
  expect(h.snapshots).toHaveBeenCalledOnce()
  expect(follow()).toBeTruthy()
  await tick(5_000)
  expect(h.snapshots).toHaveBeenCalledOnce()
})

test('an old Stop control never becomes a new Follow gesture after commit', async () => {
  const h = setup(async () => ({ kind: 'none' }))
  vi.useFakeTimers()
  const oldStart = follow()
  await click(oldStart)
  expect(oldStart.isConnected).toBe(false)
  const oldStop = stop()
  await click(oldStop)
  expect(oldStop.isConnected).toBe(false)
  await click(oldStop)
  await tick(2_000)
  expect(h.snapshots).toHaveBeenCalledOnce()
  await click(follow())
  expect(h.snapshots).toHaveBeenCalledTimes(2)
  await click(stop())
})

test('native window retirement also clears a scheduled poll after a settled response', async () => {
  const h = setup(async () => ({ kind: 'active', phase: 'begin' }))
  vi.useFakeTimers()
  await click(follow())
  expect(h.snapshots).toHaveBeenCalledOnce()
  act(() => window.dispatchEvent(new Event('blur')))
  act(() => window.dispatchEvent(new Event('focus')))
  await tick(3_000)
  expect(h.snapshots).toHaveBeenCalledOnce()
  expect(status().textContent).not.toContain('processing the instruction')
  expect(follow()).toBeTruthy()
})
