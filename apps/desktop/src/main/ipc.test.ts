import { expect, test } from 'vitest'
import { isTrustedSender } from './ipc.ts'
const app = { kind: 'app', distDir: '' } as const
const dev = { kind: 'url', url: 'http://127.0.0.1:5173' } as const
test.each([
  [app, 'braskit://app/index.html', true],
  [app, 'file:///x', false],
  [app, 'braskit://evil/', false],
  [app, 'https://evil.example', false],
  [dev, dev.url, true],
  [dev, 'http://127.0.0.1:5174', false],
] as const)('checks main frame origin %s %s', (target, url, expected) => {
  const frame = { url }
  expect(isTrustedSender({ senderFrame: frame, sender: { mainFrame: frame } }, target)).toBe(
    expected,
  )
  expect(isTrustedSender({ senderFrame: null, sender: { mainFrame: frame } }, target)).toBe(false)
  expect(isTrustedSender({ senderFrame: { url }, sender: { mainFrame: frame } }, target)).toBe(
    false,
  )
})
