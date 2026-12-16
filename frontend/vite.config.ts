import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// run.py exports BNB_API_PORT when it launches the dev server; standalone
// `npm run dev` falls back to the backend's default port.
const backend = `http://127.0.0.1:${process.env.BNB_API_PORT ?? '8010'}`

export default defineConfig({
  plugins: [react(), tailwindcss()],
  /** Two entries → two installable apps: the portal and Haven Chat, each with
   *  its own manifest and icon. chat.html is a real file in dist, so the
   *  Django SPA fallback serves it directly. */
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        chat: fileURLToPath(new URL('./chat.html', import.meta.url)),
      },
    },
  },
  server: {
    host: true,
    allowedHosts: true,
    proxy: {
      '/api': { target: backend, changeOrigin: true },
      '^/site-admin/': { target: backend, changeOrigin: true },
      '/static': { target: backend, changeOrigin: true },
      '/media': { target: backend, changeOrigin: true },
    },
  },
})
