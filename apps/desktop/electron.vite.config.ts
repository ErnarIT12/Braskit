import { defineConfig } from 'electron-vite'

// Only the main process is built: there is no preload yet, and the renderer is @braskit/web.
export default defineConfig({
  main: {
    build: {
      // Workspace packages ship TypeScript sources, so the one imported at run time is bundled.
      externalizeDeps: { exclude: ['@braskit/contracts', '@braskit/server'] },
    },
  },
})
