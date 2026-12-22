import { defineConfig } from 'electron-vite'

export default defineConfig({
  preload: {
    build: {
      externalizeDeps: false,
      rolldownOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } },
    },
  },
  main: {
    build: {
      // Workspace packages ship TypeScript sources, so the one imported at run time is bundled.
      externalizeDeps: { exclude: ['@braskit/contracts', '@braskit/i18n', '@braskit/server'] },
    },
  },
})
