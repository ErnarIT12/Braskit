import { expect, test } from 'vitest'
import { isAllowedHost, isAllowedOrigin, parseAllowedOrigin } from './origin.ts'
test('matches only listed origins or absent origin', () => {
  for (const origin of [undefined, 'braskit://app', 'BRASKIT://APP'])
    expect(isAllowedOrigin(origin, ['braskit://app'])).toBe(true)
  for (const origin of ['null', 'http://evil.example', 'http://127.0.0.1:5173'])
    expect(isAllowedOrigin(origin, ['braskit://app'])).toBe(false)
  expect(isAllowedOrigin('http://127.0.0.1:5173', ['http://127.0.0.1:5173'])).toBe(true)
})
test('matches loopback with the bound port', () => {
  for (const host of ['127.0.0.1:4000', 'localhost:4000', '[::1]:4000'])
    expect(isAllowedHost(host, 4000)).toBe(true)
  for (const host of [undefined, 'evil.example:4000', '127.0.0.1:4001'])
    expect(isAllowedHost(host, 4000)).toBe(false)
})
test.each([
  'localhost.evil.example:4000',
  '127.0.0.1.nip.io:4000',
  '::1:4000',
  '127.0.0.1:4000:4000',
  '',
])('refuses the lookalike Host "%s"', (host) => {
  expect(isAllowedHost(host, 4000)).toBe(false)
})
test.each([
  // "null" stays refused even when someone lists it.
  ['null', 'null'],
  ['braskit://app.evil', 'braskit://app'],
  ['http://127.0.0.1:4000@evil', 'http://127.0.0.1:4000'],
])('refuses the Origin "%s" while "%s" is listed', (origin, listed) => {
  expect(isAllowedOrigin(origin, [listed])).toBe(false)
})
test('accepts only a scheme and authority', () => {
  expect(parseAllowedOrigin('http://127.0.0.1:5173')).toBe('http://127.0.0.1:5173')
  for (const origin of ['http://x/path', 'ftp://x', 'http://x/'])
    expect(parseAllowedOrigin(origin)).toBeNull()
})
