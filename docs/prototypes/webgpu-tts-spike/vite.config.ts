import { defineConfig } from 'vite'

export default defineConfig({
  server: {
    port: 5179,
    strictPort: false,
    headers: {
      // Enable SharedArrayBuffer so multi-threaded WASM can also be benchmarked fairly.
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
    proxy: {
      // Optional A/B comparison against Read2Me's local Python server (`make dev-server`)
      // without adding CORS headers to apps/server/main.py.
      '/local-server': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/local-server/, ''),
      },
    },
  },
  optimizeDeps: {
    exclude: ['kokoro-js', '@huggingface/transformers', 'onnxruntime-web'],
  },
})
