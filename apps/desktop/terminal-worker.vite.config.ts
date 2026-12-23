import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    ssr: fileURLToPath(new URL('./src/terminal/terminal-worker-entry.ts', import.meta.url)),
    target: 'node26',
    outDir: 'out/terminal/worker',
    emptyOutDir: true,
    rolldownOptions: { output: { entryFileNames: 'terminal-worker.mjs' } },
  },
})
