import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { checkApiUrl } from './buildGuard.js'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const result = checkApiUrl({ mode, apiUrl: env.VITE_API_URL, vercelEnv: process.env.VERCEL_ENV })
  if (!result.ok) throw new Error(result.message)
  if (result.warning) console.warn(`\n[build] ${result.warning}\n`)

  return {
    plugins: [react()],
    server: {
      port: 3000,
      proxy: {
        '/api': {
          target: 'http://localhost:3001',
          changeOrigin: true
        }
      }
    }
  }
})
