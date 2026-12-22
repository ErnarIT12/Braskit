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

test('defers one read and reports only the actual configuration', async () => {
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
  const getConnection = () => current
  const read = () => answer.promise
  const report = (result: ReviewConfigurationResult) => reports.push(result)
  observeReviewConfiguration(old, getConnection, read, report)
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
  const report = (result: ReviewConfigurationResult) => reports.push(result)
  const getConnection = () => connection
  const unsupported = () => Promise.reject(new Error('Unknown method'))
  const malformed = async () => ({ configured: 'yes' as unknown as boolean })
  observeReviewConfiguration(connection, getConnection, unsupported, report)
  observeReviewConfiguration(connection, getConnection, malformed, report)
  await settle()
  expect(reports).toEqual(['unavailable', 'unavailable'])
})
