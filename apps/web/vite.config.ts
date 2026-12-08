import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { injectCsp } from './src/csp.ts'
import pkg from './package.json' with { type: 'json' }
export default defineConfig({
  define: { __BRASKIT_WEB_VERSION__: JSON.stringify(pkg.version) },
  base: './',
  // The content security policy has no data: source for fonts, so none may be inlined.
  build: { assetsInlineLimit: (file) => (file.endsWith('.woff2') ? false : undefined) },
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'production-csp',
      apply: 'build',
      transformIndexHtml: { order: 'post', handler: (html) => injectCsp(html) },
    },
  ],
})
