import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  // The app takes a single-instance lock, so only one test may run it at a time.
  workers: 1,
  timeout: 60_000,
  reporter: 'list',
})
