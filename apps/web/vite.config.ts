import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { injectCsp } from './src/csp.ts'
export default defineConfig({
  base: './',
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  plugins: [
    react(),
    {
      name: 'production-csp',
      apply: 'build',
      transformIndexHtml: { order: 'post', handler: (html) => injectCsp(html) },
    },
  ],
})
