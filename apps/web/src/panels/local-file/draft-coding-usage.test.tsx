import {
  advanceDraftCoding,
  getDraftCodingAvailability,
  getDraftCodingUsageSupport,
  startDraftCoding,
} from '@braskit/contracts'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import {
  setup,
  draft,
  run,
  advance,
  apply,
  cancel,
  names,
  tokens,
} from './draft-coding-test-fixture.tsx'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test.each([false, 'malformed'] as const)(
  'unnegotiated usage (%s) never appears or changes paid flow',
  async (usageSupport) => {
    const h = setup({
      usageSupport,
      start: async (runId) => ({
        kind: 'read_requested',
        runId,
        usage: { kind: 'reported', inputTokens: 99, outputTokens: 77 },
      }),
    })
    await h.ready()
    await h.user.click(run())
    await waitFor(() => expect(advance()).toBeTruthy())
    expect(h.marks[2]!.params).not.toHaveProperty('reportUsage')
    expect(tokens('Instruction request')).toEqual(['Unavailable', 'Unavailable'])
    await h.user.click(advance()!)
    await waitFor(() => expect(apply()).toBeTruthy())
    expect(tokens('Both requests')).toEqual(['Unavailable', 'Unavailable'])
    expect(names(h)).toEqual([
      getDraftCodingAvailability.name,
      getDraftCodingUsageSupport.name,
      startDraftCoding.name,
      advanceDraftCoding.name,
    ])
  },
)

test('an actual zero is measured; malformed second-stage usage does not discard valid proposal', async () => {
  const h = setup({
    start: async (runId) => ({
      kind: 'read_requested',
      runId,
      usage: { kind: 'reported', inputTokens: 0, outputTokens: 0 },
    }),
    proposal: async (runId) => ({
      kind: 'proposal',
      runId,
      oldText: 'selected',
      newText: 'updated <b>',
      usage: { kind: 'reported', inputTokens: -1, outputTokens: 4 },
    }),
  })
  await h.ready()
  await h.user.click(run())
  await waitFor(() => expect(advance()).toBeTruthy())
  expect(tokens('Instruction request')).toEqual(['0', '0'])
  await h.user.click(advance()!)
  await waitFor(() => expect(apply()).toBeTruthy())
  expect(tokens('Proposal request')).toEqual(['Unavailable', 'Unavailable'])
  expect(tokens('Both requests')).toEqual(['Unavailable', 'Unavailable'])
  await h.user.click(cancel())
  expect(screen.queryByRole('region', { name: 'Measured API tokens' })).toBeNull()
})

test('a late usage capability response after selection retirement cannot authorize a coding request', async () => {
  const pending = Promise.withResolvers<unknown>()
  const h = setup({ usageSupportResponse: () => pending.promise })
  await h.open()
  await waitFor(() =>
    expect(names(h)).toEqual([getDraftCodingAvailability.name, getDraftCodingUsageSupport.name]),
  )
  expect(screen.queryByRole('button', { name: 'Run task' })).toBeNull()
  fireEvent.change(draft(), { target: { value: 'replacement local draft' } })
  await act(async () => pending.resolve({ supported: true }))
  expect(screen.queryByRole('button', { name: 'Run task' })).toBeNull()
  expect(screen.queryByRole('region', { name: 'Measured API tokens' })).toBeNull()
  expect(names(h)).toEqual([getDraftCodingAvailability.name, getDraftCodingUsageSupport.name])
})
