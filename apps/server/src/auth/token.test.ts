import { expect, test } from 'vitest'
import { createLaunchToken, tokensEqual } from './token.ts'
test('creates distinct url-safe launch tokens', () => {
  const tokens = Array.from({ length: 100 }, createLaunchToken)
  expect(new Set(tokens).size).toBe(100)
  for (const token of tokens) expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
})
test('compares arbitrary length credentials', () => {
  const value = 'a'.repeat(43)
  expect(tokensEqual(value, value)).toBe(true)
  expect(tokensEqual(value, 'a')).toBe(false)
  expect(tokensEqual(value, 'b'.repeat(43))).toBe(false)
})
