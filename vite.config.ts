import { createReadStream, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { defineConfig, type Connect, type Plugin } from 'vite'

// Cross-origin isolation unlocks SharedArrayBuffer, which multi-threaded WASM needs.
const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}

/** Serves models/ directly, so half a gigabyte of weights is never copied into dist/. */
function localModels(): Plugin {
  const serve: Connect.NextHandleFunction = (req, res) => {
    const path = join(import.meta.dirname, 'models', basename(new URL(req.url!, 'http://localhost').pathname))
    const file = statSync(path, { throwIfNoEntry: false })
    if (!file?.isFile()) {
      res.statusCode = 404
      return res.end()
    }
    res.setHeader('Content-Type', 'application/octet-stream')
    res.setHeader('Content-Length', file.size)
    createReadStream(path).on('error', () => res.destroy()).pipe(res)
  }
  return {
    name: 'local-models',
    configureServer: (server) => void server.middlewares.use('/models', serve),
    configurePreviewServer: (server) => void server.middlewares.use('/models', serve),
  }
}

export default defineConfig({
  plugins: [localModels()],
  server: { headers },
  preview: { headers },
  worker: { format: 'es' },
  build: { target: 'es2023', assetsInlineLimit: 0 },
  optimizeDeps: { exclude: ['onnxruntime-web', '@lofcz/deepfilternet-web'] },
})
