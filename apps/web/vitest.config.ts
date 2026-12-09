import { defineConfig } from 'vitest/config'
import pkg from './package.json' with { type: 'json' }

export default defineConfig({
  define: { __BRASKIT_WEB_VERSION__: JSON.stringify(pkg.version) },
  test: { setupFiles: ['./test/setup.ts'] },
})
