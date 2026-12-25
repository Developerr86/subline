/**
 * Parakeet Redux: Moondream's 178 MB ternary build of NVIDIA parakeet-tdt-0.6b-v3 (CC BY 4.0).
 * Both encoders hold the same weights; they differ only in packing. The 2-bit one is the
 * smaller download but its kernel is CPU-only, so WebGPU gets the 4-bit packing.
 * Revisions are pinned so an upstream change can never alter what users run.
 */
const SHARED = 'https://huggingface.co/mrfakename/parakeet-redux-ONNX/resolve/0f1264f3ce3bcdab31eac2f04cdd5b720eb5fda7'
const CPU = 'https://huggingface.co/Olicorne/parakeet-tdt-0.6b-v3-redux-onnx/resolve/b7761d02c85c0b990d4e7c188b622ed6a4469ae3'

export type Device = 'gpu' | 'cpu'
type ModelFile = { url: string; bytes: number }

export const FILES = {
  preprocessor: { url: `${SHARED}/preprocessor.onnx`, bytes: 1_224_294 },
  decoder: { url: `${SHARED}/decoder_joint-model.int8.onnx`, bytes: 18_221_404 },
  vocab: { url: `${SHARED}/vocab.txt`, bytes: 93_939 },
  encoder: {
    gpu: { url: `${SHARED}/encoder-model.onnx`, bytes: 343_841_943 },
    cpu: { url: `${CPU}/w2a8/encoder-model.w2a8.onnx`, bytes: 189_893_007 },
  },
} satisfies Record<string, ModelFile | Record<Device, ModelFile>>

const CACHE = 'subline-models-v1'

/** Fetches a model file once, then serves it from the browser's Cache Storage. */
export async function fetchModel(file: ModelFile, onBytes: (loaded: number) => void): Promise<Uint8Array<ArrayBuffer>> {
  // Cache Storage can be unavailable (private windows); the app still works, it just re-downloads.
  const cache = await caches.open(CACHE).catch(() => null)
  const hit = await cache?.match(file.url)
  if (hit) {
    const data = new Uint8Array(await hit.arrayBuffer())
    if (data.byteLength === file.bytes) {
      onBytes(file.bytes)
      return data
    }
    await cache!.delete(file.url)
  }

  const response = await fetch(file.url).catch(() => null)
  if (!response) throw new Error('Could not download the speech model. Check your connection and try again.')
  if (!response.ok || !response.body) throw new Error(`Could not download the speech model (HTTP ${response.status}).`)
  const data = new Uint8Array(file.bytes)
  let loaded = 0
  const reader = response.body.getReader()
  for (;;) {
    const { done, value: chunk } = await reader.read()
    if (done) break
    if (loaded + chunk.byteLength > file.bytes) throw new Error('The speech model download was larger than expected.')
    data.set(chunk, loaded)
    loaded += chunk.byteLength
    onBytes(loaded)
  }
  if (loaded !== file.bytes) throw new Error('The speech model download was cut short. Try again.')
  await cache?.put(file.url, new Response(data)).catch((e) => console.warn('Could not cache the model', e))
  return data
}
