import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

// Build from apps/desktop using this separate QA config copied to that package's root.
// The entry stays at tests/e2e/terminal-fixture; no ordinary app build sees it.
export default defineConfig({
  ssr: { noExternal: true, external: ['electron'] },
  build: {
    ssr: fileURLToPath(
      new URL('../../tests/e2e/terminal-fixture/fixture-main.ts', import.meta.url),
    ),
    target: 'node26',
    outDir: 'out/terminal/fixture',
    emptyOutDir: true,
    rolldownOptions: { output: { entryFileNames: 'fixture-main.mjs' } },
  },
})
