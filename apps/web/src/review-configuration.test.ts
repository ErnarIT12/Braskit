import type { ConnectionState } from '@braskit/client-core'
import { expect, test, vi } from 'vitest'
import {
  observeReviewConfiguration,
  reviewConfigurationFor,
  type ReviewConfigurationResult,
} from './review-configuration.ts'

const open = (id: string, scopes: ['read'] | [] = ['read']): ConnectionState => ({
  status: 'open',
  protocol: 2,
  session: { id, scopes },
  server: { name: 'test', version: 'test' },
})
const disconnected: ConnectionState = { status: 'connecting', attempt: 1 }

async function settle() {
  await Promise.resolve()
  await Promise.resolve()
}

test('defers one read off the open callback and reports only the actual configuration', async () => {
  const connection = open('current')
  const read = vi.fn(async () => ({ configured: false }))
  const report = vi.fn()
  observeReviewConfiguration(connection, () => connection, read, report)
  expect(read).not.toHaveBeenCalled()
  expect(reviewConfigurationFor(connection, undefined)).toBe('checking')
  await settle()
  expect(read).toHaveBeenCalledTimes(1)
  expect(report).toHaveBeenCalledExactlyOnceWith('notConfigured')
})

test('absent read scope and cleanup before attach cannot start a read', async () => {
  const read = vi.fn(async () => ({ configured: true }))
  const report = vi.fn()
  const noAccess = open('write-only', [])
  observeReviewConfiguration(noAccess, () => noAccess, read, report)
  const connection = open('current')
  observeReviewConfiguration(connection, () => connection, read, report)()
  await settle()
  expect(read).not.toHaveBeenCalled()
  expect(report).not.toHaveBeenCalled()
  expect(reviewConfigurationFor(noAccess, 'configured')).toBe('unavailable')
})

test('late success after connection change cannot restore a configured result', async () => {
  const old = open('old')
  let current = old
  const answer = Promise.withResolvers<{ configured: boolean }>()
  const reports: ReviewConfigurationResult[] = []
  observeReviewConfiguration(old, () => current, () => answer.promise, (r) => reports.push(r))
  await settle()
  current = disconnected
  answer.resolve({ configured: true })
  await settle()
  expect(reports).toEqual([])
  expect(reviewConfigurationFor(disconnected, 'configured')).toBe('unavailable')
})

test('an unsupported or malformed reply remains unavailable', async () => {
  const connection = open('current')
  const reports: ReviewConfigurationResult[] = []
  const report = (r: ReviewConfigurationResult) => reports.push(r)
  observeReviewConfiguration(
    connection,
    () => connection,
    () => Promise.reject(new Error('Unknown method')),
    report,
  )
  observeReviewConfiguration(
    connection,
    () => connection,
    async () => ({ configured: 'yes' as unknown as boolean }),
    report,
  )
  await settle()
  expect(reports).toEqual(['unavailable', 'unavailable'])
})
