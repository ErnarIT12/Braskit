import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

export default defineConfig({
  // Keep the already pinned ws package intact. Its optional native addons are not staged.
  ssr: { noExternal: true, external: ['ws'] },
  build: {
    ssr: fileURLToPath(new URL('../server/src/main.ts', import.meta.url)),
    target: 'node26',
    outDir: 'out/server',
    emptyOutDir: true,
    license: true,
    rolldownOptions: {
      output: { entryFileNames: 'main.mjs', chunkFileNames: '[name]-[hash].mjs' },
    },
  },
})
