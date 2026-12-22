import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { crx } from '@crxjs/vite-plugin'
import { defineConfig } from 'vitest/config'
import manifest from './manifest.config.ts'

const ortDir = dirname(createRequire(import.meta.url).resolve('onnxruntime-web'))

export default defineConfig({
  plugins: [
    crx({ manifest }),
    {
      name: 'bundle-onnx-runtime',
      generateBundle() {
        // Both execution providers use the WebGPU-enabled JSEP runtime.
        for (const ext of ['mjs', 'wasm']) {
          const name = `ort-wasm-simd-threaded.jsep.${ext}`
          this.emitFile({ type: 'asset', fileName: 'ort/' + name, source: readFileSync(join(ortDir, name)) })
        }
      },
    },
  ],
  build: { rollupOptions: { input: { offscreen: 'offscreen.html' } } },
  resolve: { conditions: ['module', 'browser', 'development|production', 'onnxruntime-web-use-extern-wasm'] },
  optimizeDeps: { exclude: ['@huggingface/transformers', 'onnxruntime-web'] },
  worker: {
    format: 'es',
    plugins: () => [{
      name: 'remove-transformers-cdn-default',
      transform(code, id) {
        if (id.endsWith('/transformers.web.js')) {
          // MV3 must never fall back to downloading executable code.
          const local = code.replace(/ONNX_ENV\.wasm\.wasmPaths = `https:\/\/cdn\.jsdelivr\.net[^`]+`;/, '')
          if (local.includes('cdn.jsdelivr.net')) this.error('Unexpected Transformers.js CDN reference')
          return local
        }
      },
    }],
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'happy-dom',
  },
})
