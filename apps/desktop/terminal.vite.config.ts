import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    lib: {
      entry: fileURLToPath(new URL('./src/terminal/terminal-renderer.ts', import.meta.url)),
      formats: ['es'],
      fileName: () => 'terminal.js',
      cssFileName: 'terminal',
    },
    outDir: 'out/terminal/renderer',
    emptyOutDir: true,
    license: true,
  },
})
