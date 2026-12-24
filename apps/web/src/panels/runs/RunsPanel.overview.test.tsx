import { resources } from '@braskit/i18n'
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { projectChoice } from '../../review-handoff/model.ts'
import { project } from '../projects/fake-session.ts'
import { alpha, beta, refresh, setup } from './runs-test-fixture.tsx'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})
const mode = () => screen.getByRole('combobox', { name: 'Run view' })
const check = () => screen.getByRole('button', { name: 'Check shown projects' })
const overviewStatus = () => screen.getByRole('status', { name: 'Across-project coding status' })
const reported = {
  rows: [
    {
      projectId: alpha,
      kind: 'reported',
      single: { kind: 'none' },
      parallel: { kind: 'active', workers: ['begin', 'awaiting'] },
    },
    {
      projectId: beta,
      kind: 'reported',
      single: { kind: 'none' },
      parallel: { kind: 'unavailable' },
    },
  ],
}
const emptyRows = (projectIds: string[]) => ({
  rows: projectIds.map((projectId) => ({ projectId, kind: 'unavailable' })),
})
function fixture(
  response: (params: unknown) => Promise<unknown> = async () => reported,
  initial: string | null = alpha,
) {
  return setup(async () => ({ kind: 'none' }), initial, true, undefined, {
    overviewResponse: response,
  })
}
async function enter() {
  await act(async () => fireEvent.change(mode(), { target: { value: 'overview' } }))
}
async function click(button: HTMLElement) {
  await act(async () => button.click())
}
async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

test('manual across-project snapshot shows own real stages, unavailable distinct, without polling or other reads', async () => {
  const h = fixture()
  await enter()
  expect(screen.getByText('Alpha workspace')).toBeTruthy()
  expect(screen.getByText('Beta workspace')).toBeTruthy()
  expect(h.container.textContent).not.toContain('C:\\work\\')
  expect(h.overviewSnapshots).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: 'Follow run' })).toBeNull()
  vi.useFakeTimers()
  await click(check())
  expect(h.overviewSnapshots).toHaveBeenCalledExactlyOnceWith({ projectIds: [alpha, beta] })
  expect(screen.getByText(/Worker A: Instruction request/)).toBeTruthy()
  expect(screen.getByText(/Worker B: Awaiting your confirmation/)).toBeTruthy()
  expect(screen.getAllByText('No own run reported')).toHaveLength(2)
  expect(screen.getByText('Run status is unavailable.')).toBeTruthy()
  expect(h.snapshots).not.toHaveBeenCalled()
  expect(h.parallelSnapshots).not.toHaveBeenCalled()
  expect(h.dispatch).not.toHaveBeenCalled()
  await tick(10_000)
  expect(overviewStatus().textContent).toContain('Snapshot expired')
  expect(screen.queryByText(/Worker A: Instruction request/)).toBeNull()
  await tick(120_000)
  expect(h.overviewSnapshots).toHaveBeenCalledOnce()
})

test('shared workbench can explicitly check registered rows; missing visibility/read-write authority cannot', async () => {
  const h = fixture(undefined, null)
  expect(mode()).toHaveProperty('value', 'overview')
  expect(h.overviewSnapshots).not.toHaveBeenCalled()
  await click(check())
  expect(h.overviewSnapshots).toHaveBeenCalledOnce()
  h.unmount()
  const noHost = setup(async () => ({ kind: 'none' }), null, false, undefined, {
    overviewResponse: async () => reported,
  })
  await enter()
  expect(check()).toHaveProperty('disabled', true)
  await click(check())
  expect(noHost.overviewSnapshots).not.toHaveBeenCalled()
  noHost.unmount()
  const readOnly = fixture(undefined, null)
  await enter()
  const link = readOnly.connection.getState()
  if (link.status !== 'open') throw Error('Expected open test connection')
  act(() =>
    readOnly.connection.setState({ ...link, session: { ...link.session, scopes: ['read'] } }, true),
  )
  expect(check()).toHaveProperty('disabled', true)
  await click(check())
  expect(readOnly.overviewSnapshots).not.toHaveBeenCalled()
})

test('at most eight shown registrations; page changes retire pending results and wait for physical gate', async () => {
  const projects = Array.from({ length: 10 }, (_, index) =>
    project(
      `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      `Workspace ${index + 1}`,
    ),
  )
  const pending = Promise.withResolvers<unknown>()
  let response = (_params: unknown) => pending.promise
  const h = setup(async () => ({ kind: 'none' }), alpha, true, undefined, {
    projects,
    overviewResponse: (params) => response(params),
  })
  await enter()
  expect(screen.getByText('Workspace 8')).toBeTruthy()
  expect(screen.queryByText('Workspace 9')).toBeNull()
  await click(check())
  expect(h.overviewSnapshots).toHaveBeenCalledExactlyOnceWith({
    projectIds: projects.slice(0, 8).map((p) => p.id),
  })
  await click(screen.getByRole('button', { name: 'Next projects' }))
  expect(screen.queryByText('Workspace 1')).toBeNull()
  expect(screen.getByText('Workspace 9')).toBeTruthy()
  expect(check()).toHaveProperty('disabled', true)
  response = async (params) => emptyRows((params as { projectIds: string[] }).projectIds)
  await act(async () => pending.resolve(emptyRows(projects.slice(0, 8).map((p) => p.id))))
  expect(screen.queryByText('Project status unavailable.')).toBeNull()
  expect(check()).toHaveProperty('disabled', false)
  await click(check())
  expect(h.overviewSnapshots).toHaveBeenCalledTimes(2)
  expect(h.overviewSnapshots).toHaveBeenLastCalledWith({
    projectIds: projects.slice(8).map((p) => p.id),
  })
  expect(screen.getAllByText('Project status unavailable.')).toHaveLength(2)
})

test.each(['order', 'extra', 'missing', 'duplicate', 'conflict'] as const)(
  'does not paint or fan out on malformed %s result',
  async (kind) => {
    const rows = reported.rows
    const invalid =
      kind === 'order'
        ? [rows[1], rows[0]]
        : kind === 'extra'
          ? [{ ...rows[0], private: 'SECRET_FIXTURE' }, rows[1]]
          : kind === 'missing'
            ? [rows[0]]
            : kind === 'duplicate'
              ? [rows[0], rows[0]]
              : [rows[0], { ...rows[1], single: { kind: 'active', phase: 'begin' } }]
    const h = fixture(async () => ({ rows: invalid }))
    await enter()
    await click(check())
    expect(overviewStatus().textContent).toContain('could not be verified')
    expect(h.container.textContent).not.toContain('SECRET_FIXTURE')
    expect(screen.queryByText(/Worker A: Instruction request/)).toBeNull()
    expect(h.snapshots).not.toHaveBeenCalled()
    expect(h.parallelSnapshots).not.toHaveBeenCalled()
  },
)

test.each([
  'registration',
  'connection',
  'dock',
  'panel visibility',
  'project',
  'blur',
  'mode',
] as const)('old response cannot cross %s retirement', async (event) => {
  const pending = Promise.withResolvers<unknown>()
  const h = fixture(() => pending.promise)
  await enter()
  act(() => check().click())
  const link = h.connection.getState()
  act(() => {
    if (event === 'registration') {
      h.confirm({ remove: [beta] })
      h.confirm({ upsert: [project(beta, 'Beta workspace')] })
    } else if (event === 'connection') {
      h.connection.setState({ status: 'connecting', attempt: 1 }, true)
      h.connection.setState(link, true)
    } else if (event === 'dock') {
      h.move(true)
      h.move(false)
    } else if (event === 'panel visibility') {
      h.show(false)
      h.show(true)
    } else if (event === 'project') {
      projectChoice(h.broker, () => {})(beta)
    } else if (event === 'blur') {
      window.dispatchEvent(new Event('blur'))
    } else fireEvent.change(mode(), { target: { value: 'single' } })
  })
  await act(async () => pending.resolve(reported))
  expect(screen.queryByText(/Worker A: Instruction request/)).toBeNull()
  expect(h.overviewSnapshots).toHaveBeenCalledOnce()
})

test('same physical gate spans scoped, overview, and close/reopen', async () => {
  const first = Promise.withResolvers<unknown>()
  const second = Promise.withResolvers<unknown>()
  const h = setup(() => first.promise, alpha, true, undefined, {
    overviewResponse: () => second.promise,
  })
  act(() => refresh().click())
  await enter()
  expect(check()).toHaveProperty('disabled', true)
  await act(async () => first.resolve({ kind: 'active', phase: 'propose' }))
  expect(check()).toHaveProperty('disabled', false)
  act(() => check().click())
  h.remount()
  expect(refresh()).toHaveProperty('disabled', true)
  await enter()
  expect(check()).toHaveProperty('disabled', true)
  await act(async () => second.resolve(reported))
  expect(screen.queryByText(/Worker A: Instruction request/)).toBeNull()
  expect(check()).toHaveProperty('disabled', false)
  expect(h.snapshots).toHaveBeenCalledOnce()
  expect(h.overviewSnapshots).toHaveBeenCalledOnce()
})

test('actual shared project switch commit revokes the old overview gesture before a workbench remount', async () => {
  const h = setup(async () => ({ kind: 'none' }), null, true, undefined, {
    overviewResponse: async () => reported,
    withSwitcher: true,
  })
  await enter()
  const old = check()
  expect(old).toHaveProperty('disabled', false)
  const picker = screen.getByRole('combobox', {
    name: resources.en.translation.shell.projectLayout.label,
  })
  act(() => {
    fireEvent.change(picker, { target: { value: alpha } })
    expect(h.chosen).toHaveBeenCalledExactlyOnceWith(alpha)
    // This fixture intentionally has not changed context or remounted yet.
    expect(old.isConnected).toBe(true)
    old.click()
  })
  expect(h.overviewSnapshots).not.toHaveBeenCalled()
})

test('empty list never calls an endpoint', async () => {
  const h = setup(async () => ({ kind: 'none' }), null, true, undefined, {
    projects: [],
    overviewResponse: async () => reported,
  })
  await enter()
  expect(overviewStatus().textContent).toContain('No registered projects')
  expect(check()).toHaveProperty('disabled', true)
  await click(check())
  expect(h.overviewSnapshots).not.toHaveBeenCalled()
})

test('unsupported overview read never falls back to individual status calls', async () => {
  const h = fixture(async () => {
    throw Error('synthetic unsupported local method')
  })
  await enter()
  await click(check())
  expect(overviewStatus().textContent).toContain('could not be verified')
  expect(h.overviewSnapshots).toHaveBeenCalledOnce()
  expect(h.snapshots).not.toHaveBeenCalled()
  expect(h.parallelSnapshots).not.toHaveBeenCalled()
})

const switchBeta = () => screen.getByRole('button', { name: 'Switch workbench: 2. Beta workspace' })
function withRoute(initial: string | null = alpha) {
  return setup(async () => ({ kind: 'none' }), initial, true, undefined, {
    withSwitcher: true,
    overviewResponse: async () => reported,
  })
}
test('across-project status rows switch the exact registered workbench only on an explicit gesture', async () => {
  const h = withRoute()
  await enter()
  expect(screen.getByText('Current workbench')).toBeTruthy()
  expect(h.overviewSnapshots).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: 'Switch workbench: 1. Alpha workspace' })).toBeNull()
  await click(check())
  expect(h.overviewSnapshots).toHaveBeenCalledOnce()
  const stale = switchBeta()
  await click(stale)
  expect(h.chosen).toHaveBeenCalledExactlyOnceWith(beta)
  await click(stale)
  expect(h.chosen).toHaveBeenCalledExactlyOnceWith(beta)
  expect(h.overviewSnapshots).toHaveBeenCalledOnce()
  expect(h.snapshots).not.toHaveBeenCalled()
  expect(h.parallelSnapshots).not.toHaveBeenCalled()
  expect(h.dispatch).not.toHaveBeenCalled()
})
test('workspace switch from Runs uses the actual draft marker Stay/Discard controller', async () => {
  const h = withRoute()
  await enter()
  const release = h.markers.hold(),
    dirty = h.markers.current()
  try {
    await click(switchBeta())
    expect(screen.getByRole('alertdialog', { name: 'Switch workbench?' })).toBeTruthy()
    await click(screen.getByRole('button', { name: 'Stay here' }))
    expect(h.chosen).not.toHaveBeenCalled()
    expect(h.markers.current()).toBe(dirty)
    await click(switchBeta())
    await click(screen.getByRole('button', { name: 'Discard and switch' }))
    expect(h.chosen).toHaveBeenCalledExactlyOnceWith(beta)
    expect(h.overviewSnapshots).not.toHaveBeenCalled()
    expect(h.dispatch).not.toHaveBeenCalled()
  } finally {
    release()
  }
})
test.each(['visibility', 'registration', 'connection', 'dock', 'page', 'mode'] as const)(
  'a retired Runs origin cannot confirm old workspace switch after %s',
  async (event) => {
    const h = withRoute()
    await enter()
    const modeControl = mode(),
      old = switchBeta(),
      release = h.markers.hold(),
      link = h.connection.getState()
    try {
      await click(old)
      const discard = screen.getByRole('button', { name: 'Discard and switch' })
      act(() => {
        if (event === 'visibility') {
          h.show(false)
          h.show(true)
        } else if (event === 'registration') {
          h.confirm({ remove: [beta] })
          h.confirm({ upsert: [project(beta, 'Beta workspace')] })
        } else if (event === 'connection') {
          h.connection.setState({ status: 'connecting', attempt: 1 }, true)
          h.connection.setState(link, true)
        } else if (event === 'dock') {
          h.move(true)
          h.move(false)
        } else if (event === 'page') {
          window.dispatchEvent(new Event('pagehide'))
          window.dispatchEvent(new Event('pageshow'))
        } else fireEvent.change(modeControl, { target: { value: 'single' } })
        discard.click()
      })
      expect(h.chosen).not.toHaveBeenCalled()
      expect(screen.queryByRole('alertdialog', { name: 'Switch workbench?' })).toBeNull()
      expect(old.isConnected).toBe(false)
      discard.click()
      expect(h.chosen).not.toHaveBeenCalled()
      if (event === 'mode') await enter()
      await click(switchBeta())
      await click(screen.getByRole('button', { name: 'Discard and switch' }))
      expect(h.chosen).toHaveBeenCalledExactlyOnceWith(beta)
      expect(h.overviewSnapshots).not.toHaveBeenCalled()
      expect(h.snapshots).not.toHaveBeenCalled()
      expect(h.parallelSnapshots).not.toHaveBeenCalled()
      expect(h.dispatch).not.toHaveBeenCalled()
    } finally {
      release()
    }
  },
)
test('duplicate project display names retain exact row identity in Shared workbench', async () => {
  const h = setup(async () => ({ kind: 'none' }), null, true, undefined, {
    withSwitcher: true,
    projects: [project(alpha, 'Same'), project(beta, 'Same')],
  })
  await enter()
  expect(screen.queryByText('Current workbench')).toBeNull()
  await click(screen.getByRole('button', { name: 'Switch workbench: 2. Same' }))
  expect(h.chosen).toHaveBeenCalledExactlyOnceWith(beta)
  expect(h.overviewSnapshots).not.toHaveBeenCalled()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('an across-project snapshot can show two real independent pairs without allowing a solo overlap', async () => {
  const h = fixture(async () => ({
    rows: [alpha, beta].map((projectId) => ({
      projectId,
      kind: 'reported',
      single: { kind: 'none' },
      parallel: { kind: 'active', workers: ['begin', 'awaiting'] },
    })),
  }))
  await enter()
  await click(check())
  expect(screen.getAllByText(/Worker A: Instruction request/)).toHaveLength(2)
  expect(screen.getAllByText(/Worker B: Awaiting your confirmation/)).toHaveLength(2)
  expect(h.snapshots).not.toHaveBeenCalled()
  expect(h.parallelSnapshots).not.toHaveBeenCalled()
})
