import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwind()],
  build: { outDir: 'dist/web' },
  server: { proxy: { '/api': 'http://localhost:3000', '/socket.io': {target: 'ws://localhost:3000', ws: true} } },
})
