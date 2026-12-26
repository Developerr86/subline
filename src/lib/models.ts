import manifest from './models.json'

/**
 * Parakeet Redux: Moondream's ternary build of NVIDIA parakeet-tdt-0.6b-v3 (CC BY 4.0).
 * Both encoders hold the same weights; they differ only in packing. The 2-bit one is
 * smaller but its kernel is CPU-only, so WebGPU gets the 4-bit packing.
 *
 * scripts/start.mjs downloads the files listed in models.json into models/, and the local
 * server serves them from there. The list pins exact revisions and checksums.
 */
export type Device = 'gpu' | 'cpu'
export type ModelFile = { name: string; bytes: number }

export const filesFor = (device: Device): ModelFile[] =>
  ['preprocessor.onnx', 'decoder.onnx', 'vocab.txt', `encoder-${device}.onnx`].map(
    (name) => manifest.find((f) => f.name === name)!,
  )

const MISSING = 'The speech model is missing from the models folder. Close Subline and run the start script again.'

export async function readModel(file: ModelFile, onBytes: (loaded: number) => void): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(`/models/${file.name}`).catch(() => null)
  if (!response) throw new Error('Subline has stopped running. Run the start script again, then reload this page.')
  if (!response.ok || !response.body) throw new Error(MISSING)
  const data = new Uint8Array(file.bytes)
  let loaded = 0
  const reader = response.body.getReader()
  for (;;) {
    const { done, value: chunk } = await reader.read()
    if (done) break
    if (loaded + chunk.byteLength > file.bytes) throw new Error(MISSING)
    data.set(chunk, loaded)
    loaded += chunk.byteLength
    onBytes(loaded)
  }
  if (loaded !== file.bytes) throw new Error(MISSING)
  return data
}
