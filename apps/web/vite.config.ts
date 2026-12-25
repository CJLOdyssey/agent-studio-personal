import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const target = env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:8080'
  const proxy = { '/v1': { target } }
  return {
    plugins: [react()],
    build: {
      outDir: 'dist',
      rollupOptions: {
        output: {
          // Split long-lived vendor code from app code so that a product release only
          // invalidates the chunks it actually touched. Chunking stays synchronous:
          // module evaluation order is unchanged, so first paint timing is unaffected.
          manualChunks(id: string) {
            if (!id.includes('node_modules')) return undefined
            if (/node_modules\/(react|react-dom|react-router|scheduler)\//.test(id)) {
              return 'vendor-react'
            }
            if (/node_modules\/@tanstack\//.test(id)) return 'vendor-query'
            if (/node_modules\/(marked|dompurify|@?simple-dom|entities)\//.test(id)) {
              return 'vendor-markdown'
            }
            return 'vendor'
          },
        },
      },
    },
    server: { proxy },
    preview: { proxy },
  }
})
