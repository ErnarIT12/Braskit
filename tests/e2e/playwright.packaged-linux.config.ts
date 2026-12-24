import { defineConfig } from '@playwright/test'

// Separate from ordinary source tests: the packaged job must never "pass" by skipping.
export default defineConfig({
  testDir: '.',
  testMatch: 'packaged-linux.staged.ts',
  workers: 1,
  timeout: 120_000,
  reporter: 'list',
  use: { trace: 'off', screenshot: 'off', video: 'off' },
})
