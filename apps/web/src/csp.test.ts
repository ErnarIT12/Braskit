import { expect, test } from 'vitest'
import { injectCsp, PRODUCTION_CSP } from './csp.ts'
test('places the production policy before other head elements', () => {
  expect(injectCsp('<head><title>Braskit</title></head>')).toBe(
    '<head><meta http-equiv="Content-Security-Policy" content="' +
      PRODUCTION_CSP +
      '"><title>Braskit</title></head>',
  )
})
test('restricts scripts to the app origin', () => {
  expect(PRODUCTION_CSP).toContain("script-src 'self';")
  expect(PRODUCTION_CSP).not.toMatch(/unsafe-inline|unsafe-eval/)
})
test('keeps head attributes and injects a custom policy first', () => {
  expect(injectCsp('<head lang="en"><title>Braskit</title>', "default-src 'none'")).toBe(
    `<head lang="en"><meta http-equiv="Content-Security-Policy" content="default-src 'none'"><title>Braskit</title>`,
  )
})
test('requires a head tag', () =>
  expect(() => injectCsp('<body></body>')).toThrow('Missing <head> tag for CSP injection'))
test('escapes the policy attribute', () =>
  expect(injectCsp('<head>', 'a&"b')).toContain('content="a&amp;&quot;b"'))
