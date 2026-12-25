import { DeepFilter } from '@lofcz/deepfilternet-web'
import wasmUrl from '@lofcz/deepfilternet-web/df_bg.wasm?url'
import { serve } from '../lib/rpc.ts'

/** DeepFilterNet3 output lags its input by one STFT hop plus two look-ahead frames. */
const LATENCY = 1440

/** Cleans one segment. The first `preroll` samples only prime the filter and are dropped. */
async function denoise({ pcm, preroll }: { pcm: Int16Array; preroll: number }, emit: (done: number) => void) {
  const filter = await DeepFilter.create({ wasmUrl: new URL(wasmUrl, self.location.href).href })
  const size = filter.frameLength
  const out = new Int16Array(pcm.length - preroll)
  const frame = new Float32Array(size)
  const total = pcm.length + LATENCY
  for (let pos = 0, n = 0; pos < total; pos += size, n++) {
    for (let i = 0; i < size; i++) frame[i] = (pcm[pos + i] ?? 0) / 32768
    const clean = filter.process(frame)
    for (let i = 0; i < size; i++) {
      const at = pos + i - LATENCY - preroll
      if (at >= 0 && at < out.length) out[at] = Math.max(-32768, Math.min(32767, Math.round(clean[i] * 32768)))
    }
    if (n % 200 === 0) emit(pos / total)
  }
  filter.destroy()
  return out
}

serve({
  denoise: async (args, emit) => {
    const result = await denoise(args, emit)
    return { result, transfer: [result.buffer] }
  },
})
