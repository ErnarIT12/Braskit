import { test, expect } from 'vitest'
test('loads the workbench entry point', async () => {
  expect(await import('./index.ts')).toBeDefined()
})
