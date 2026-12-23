import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

// An independent build, not a second input of the normal sandbox preload. Electron's
// sandbox loader cannot require a generated relative chunk.
export default defineConfig({
  ssr: { noExternal: true, external: ['electron'] },
  build: {
    ssr: fileURLToPath(new URL('./src/terminal/terminal-preload-entry.ts', import.meta.url)),
    outDir: 'out/terminal/preload',
    emptyOutDir: true,
    rolldownOptions: {
      output: { format: 'cjs', entryFileNames: 'terminal-preload.cjs', inlineDynamicImports: true },
    },
  },
})
