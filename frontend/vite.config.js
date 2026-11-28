import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': {
        // 127.0.0.1 y no "localhost": el backend solo escucha en IPv4 local y
        // Node puede resolver "localhost" como ::1 (IPv6).
        target: 'http://127.0.0.1:3001',
        changeOrigin: true
      }
    }
  }
})
