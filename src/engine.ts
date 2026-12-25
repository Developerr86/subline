import { SAMPLE_RATE } from './lib/pcm.ts'
import { WorkerClient } from './lib/rpc.ts'
import type { Device } from './lib/models.ts'
import type { ExportArgs } from './workers/media.ts'
import type { SttEvent, SttResult } from './workers/stt.ts'

const stt = new WorkerClient(() => new Worker(new URL('./workers/stt.ts', import.meta.url), { type: 'module' }))
const media = new WorkerClient(() => new Worker(new URL('./workers/media.ts', import.meta.url), { type: 'module' }))
const denoisers = Array.from(
  { length: Math.max(1, Math.min(4, Math.floor(navigator.hardwareConcurrency / 2))) },
  () => new WorkerClient(() => new Worker(new URL('./workers/denoise.ts', import.meta.url), { type: 'module' })),
)

type Pcm = Int16Array<ArrayBuffer>
type OnProgress = (done: number) => void

export const detectDevice = () => stt.call<Device>('detect', null)

export const transcribe = (pcm: Pcm, device: Device | 'auto', onEvent: (e: SttEvent) => void) =>
  stt.call<SttResult, SttEvent>('transcribe', { pcm, device }, { onEvent })

export const extractAudio = (file: File, onProgress: OnProgress) =>
  media.call<Pcm | null, number>('extract', { file }, { onEvent: onProgress })

export const renderVideo = (args: ExportArgs, onProgress: OnProgress) =>
  media.call<Blob | null, number>('render', args, {
    onEvent: onProgress,
  })

/** Splits the track across workers. Each segment starts early so the filter has settled by its real start. */
export async function denoise(pcm: Pcm, onProgress: OnProgress): Promise<Pcm> {
  const PREROLL = 2 * SAMPLE_RATE
  const count = Math.max(1, Math.min(denoisers.length, Math.floor(pcm.length / (20 * SAMPLE_RATE))))
  const size = Math.ceil(pcm.length / count)
  const progress = new Array<number>(count).fill(0)
  const out = new Int16Array(pcm.length)
  try {
    await Promise.all(
      progress.map(async (_, i) => {
        const start = i * size
        const preroll = Math.min(PREROLL, start)
        const segment = pcm.slice(start - preroll, Math.min(pcm.length, start + size))
        const clean = await denoisers[i].call<Pcm, number>('denoise', { pcm: segment, preroll }, {
          transfer: [segment.buffer],
          onEvent: (done) => {
            progress[i] = done
            onProgress(progress.reduce((a, b) => a + b, 0) / count)
          },
        })
        out.set(clean, start)
      }),
    )
  } finally {
    // Each worker holds a 34 MB module; free them, denoising is an occasional step.
    denoisers.forEach((d) => d.kill())
  }
  return out
}

export function cancelAll() {
  stt.kill()
  media.kill()
  denoisers.forEach((d) => d.kill())
}
