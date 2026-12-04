import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

const launcher = resolve(__dirname, '../launcher/src')

/**
 * The web is the launcher's own renderer (Cinema skin) with window.api backed by the Orus API.
 * Libraries are deduped so the launcher's files and these share one React, zustand and three.
 */
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@shared': resolve(launcher, 'shared'),
      '@renderer': resolve(launcher, 'renderer/src')
    },
    dedupe: ['react', 'react-dom', 'zustand', 'three']
  },
  server: {
    port: 5173,
    // In development the API runs on its own port.
    proxy: { '/api': 'http://localhost:8000' },
    fs: { allow: [resolve(__dirname, '..')] }
  },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 1500 }
})
