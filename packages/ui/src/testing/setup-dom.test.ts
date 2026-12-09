// @vitest-environment jsdom
import { expect, test } from 'vitest'
import './setup-dom.ts'

test('the test window gets a matchMedia that reports no match and accepts listeners', () => {
  expect(typeof window.matchMedia).toBe('function')
  const query = window.matchMedia('(prefers-color-scheme: dark)')
  expect(query.matches).toBe(false)
  expect(() => {
    const listener = () => {}
    query.addEventListener('change', listener)
    query.removeEventListener('change', listener)
  }).not.toThrow()
})
