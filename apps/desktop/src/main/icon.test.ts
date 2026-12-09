import { expect, test } from 'vitest'
import { windowIcon, type WindowIconSources } from './icon.ts'

const sources: WindowIconSources = {
  ico: 'apps/desktop/resources/icon.ico',
  png: 'apps/desktop/resources/icon.png',
}

test.each([
  ['win32', sources.ico],
  ['darwin', sources.png],
  ['linux', sources.png],
] as const)('picks the icon of %s', (platform, expected) => {
  expect(windowIcon(platform, sources)).toBe(expected)
})
