import { expect, test } from 'vitest'
import { injectCsp, PRODUCTION_CSP } from './csp.ts'
import popoutHtml from '../public/popout.html?raw'
test('places the production policy before other head elements', () => {
  expect(injectCsp('<head><title>Braskit</title></head>')).toBe(
    '<head><meta http-equiv="Content-Security-Policy" content="' +
      PRODUCTION_CSP +
      '"><title>Braskit</title></head>',
  )
})
const directive = (name: string) =>
  PRODUCTION_CSP.split('; ').find((entry) => entry.startsWith(`${name} `))
test('restricts scripts to the app origin', () => {
  expect(directive('script-src')).toBe("script-src 'self'")
  expect(PRODUCTION_CSP).not.toContain('unsafe-eval')
})
test('allows inline styles, which the interface libraries insert, and nothing else inline', () => {
  expect(directive('style-src')).toBe("style-src 'self' 'unsafe-inline'")
  expect(PRODUCTION_CSP.match(/unsafe-inline/g)).toHaveLength(1)
})
test('connects only to loopback sources that browsers accept', () => {
  // Chromium rejects IPv6 literals in a source list.
  expect(directive('connect-src')).toBe('connect-src ws://127.0.0.1:* ws://localhost:*')
  expect(PRODUCTION_CSP).not.toMatch(/[[\]]/)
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

test('the page for popout windows carries the production policy and runs no scripts', () => {
  const meta = popoutHtml.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/)
  expect(meta?.[1]).toBe(PRODUCTION_CSP)
  expect(popoutHtml).not.toMatch(/<script/i)
  expect(popoutHtml).not.toMatch(/\son[a-z]+=/i)
})
