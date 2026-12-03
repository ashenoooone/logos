import { fileURLToPath } from 'node:url'

import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

const backendProxy = {
  // Префиксы API; SPA-маршруты не должны с ними пересекаться.
  '/health': 'http://127.0.0.1:8000',
  '/auth': 'http://127.0.0.1:8000',
  '/admin': 'http://127.0.0.1:8000',
  '/invitations': 'http://127.0.0.1:8000',
  '/account': 'http://127.0.0.1:8000',
  '/conversations': 'http://127.0.0.1:8000',
  '/messages': 'http://127.0.0.1:8000',
  '/tags': 'http://127.0.0.1:8000',
  '/templates': 'http://127.0.0.1:8000',
  '/managers': 'http://127.0.0.1:8000',
}

export default defineConfig({
  // Демо на GitHub Pages живёт в подпапке: VITE_BASE=/logos/.
  base: process.env.VITE_BASE ?? '/',
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    proxy: backendProxy,
  },
  preview: {
    proxy: backendProxy,
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/app/test/setup.ts'],
  },
})
