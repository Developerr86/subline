import { defineConfig } from 'vite'

// Cross-origin isolation unlocks SharedArrayBuffer, which multi-threaded WASM needs.
// Production hosts must send the same two headers (see public/_headers).
const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}

export default defineConfig({
  base: './',
  server: { headers },
  preview: { headers },
  worker: { format: 'es' },
  build: { target: 'es2023', assetsInlineLimit: 0 },
  optimizeDeps: { exclude: ['onnxruntime-web', '@lofcz/deepfilternet-web'] },
})
