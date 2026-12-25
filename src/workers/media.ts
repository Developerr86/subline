import {
  ALL_FORMATS, AudioSample, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, NullTarget, Output,
  QUALITY_HIGH, StreamTarget, WavOutputFormat, getFirstEncodableAudioCodec, getFirstEncodableVideoCodec,
} from 'mediabunny'
import { drawCaption, loadCaptionFont, type CaptionStyle } from '../lib/caption.ts'
import { cueAt, type Cue } from '../lib/cues.ts'
import { SAMPLE_RATE } from '../lib/pcm.ts'
import { serve } from '../lib/rpc.ts'

export type ExportArgs = {
  file: File
  cues: Cue[]
  style: CaptionStyle
  /** Replacement audio track; null keeps the original audio untouched. */
  pcm: Int16Array | null
  /** Stream to disk when the browser supports it; null collects the file in memory. */
  handle: FileSystemFileHandle | null
}

const open = (file: File) => new Input({ source: new BlobSource(file), formats: ALL_FORMATS })

/** Decodes the primary audio track to 48 kHz mono, aligned to the video's own timeline. */
async function extract({ file }: { file: File }, emit: (done: number) => void): Promise<Int16Array<ArrayBuffer> | null> {
  using input = open(file)
  const track = await input.getPrimaryAudioTrack()
  if (!track) return null

  let pcm = new Int16Array(Math.ceil((await track.computeDuration()) * SAMPLE_RATE) + SAMPLE_RATE)
  let length = 0
  const conversion = await Conversion.init({
    input,
    // Only the process hook matters; the encoded output is thrown away.
    output: new Output({ format: new WavOutputFormat(), target: new NullTarget() }),
    tracks: 'primary',
    trim: { start: 0 },
    video: { discard: true },
    audio: {
      codec: 'pcm-s16',
      numberOfChannels: 1,
      sampleRate: SAMPLE_RATE,
      forceTranscode: true,
      process(sample) {
        const at = Math.max(0, Math.round(sample.timestamp * SAMPLE_RATE))
        const end = at + sample.numberOfFrames
        if (end > pcm.length) {
          const grown = new Int16Array(Math.ceil(end * 1.25))
          grown.set(pcm)
          pcm = grown
        }
        sample.copyTo(pcm.subarray(at, end), { planeIndex: 0, format: 's16' })
        length = Math.max(length, end)
        return sample
      },
    },
    showWarnings: false,
  })
  if (!conversion.isValid) throw new Error("This browser can't decode the video's audio track.")
  conversion.onProgress = emit
  await conversion.execute()
  return pcm.slice(0, length)
}

async function render(args: ExportArgs, emit: (done: number) => void): Promise<Blob | null> {
  await loadCaptionFont()
  try {
    return await renderWith('no-preference', args, emit)
  } catch (error) {
    // Hardware codecs reject some valid videos (odd dimensions, unusual profiles). The <video>
    // element quietly switches to software in that case; WebCodecs leaves it to us.
    if (!(error instanceof DOMException) || !['EncodingError', 'OperationError'].includes(error.name)) throw error
    console.warn('Hardware video codec failed, retrying in software', error)
    return await renderWith('prefer-software', args, emit)
  }
}

async function renderWith(
  hardwareAcceleration: 'no-preference' | 'prefer-software',
  { file, cues, style, pcm, handle }: ExportArgs,
  emit: (done: number) => void,
): Promise<Blob | null> {
  using input = open(file)
  const track = await input.getPrimaryVideoTrack()
  if (!track) throw new Error('This file has no video track.')

  // H.264 needs even dimensions.
  const width = (await track.getDisplayWidth()) & ~1
  const height = (await track.getDisplayHeight()) & ~1
  const codec = await getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { width, height, quality: QUALITY_HIGH })
  if (!codec) throw new Error("This browser can't encode video at this resolution. Try the latest Chrome or Edge.")

  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d', { alpha: false })!
  const buffer = handle ? null : new BufferTarget()
  const conversion = await Conversion.init({
    input,
    output: new Output({
      format: new Mp4OutputFormat({ fastStart: buffer ? 'in-memory' : false }),
      target: buffer ?? new StreamTarget(await handle!.createWritable(), { chunked: true }),
    }),
    tracks: 'primary',
    trim: { start: 0 },
    video: {
      codec,
      quality: QUALITY_HIGH,
      forceTranscode: true,
      hardwareAcceleration,
      allowRotationMetadata: false,
      processedWidth: width,
      processedHeight: height,
      process(sample) {
        sample.draw(ctx, 0, 0, width, height)
        const cue = cueAt(cues, sample.timestamp)
        if (cue) drawCaption(ctx, width, height, cue.text, style)
        return canvas
      },
    },
    audio: pcm
      ? {
          codec: (await getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: 1, sampleRate: SAMPLE_RATE })) ?? undefined,
          numberOfChannels: 1,
          sampleRate: SAMPLE_RATE,
          forceTranscode: true,
          process(sample) {
            const data = new Int16Array(sample.numberOfFrames)
            const at = Math.max(0, Math.round(sample.timestamp * SAMPLE_RATE))
            data.set(pcm.subarray(at, at + data.length))
            return new AudioSample({
              data, format: 's16', numberOfChannels: 1, sampleRate: SAMPLE_RATE, timestamp: sample.timestamp,
            })
          },
        }
      : undefined,
    showWarnings: false,
  })

  const lost = conversion.discardedTracks.filter((d) => d.reason !== 'discarded_by_user' && d.track !== undefined)
  if (lost.some((d) => d.track.type === 'video')) throw new Error("This browser can't decode this video's codec.")
  if (lost.some((d) => d.track.type === 'audio')) throw new Error("This browser can't convert this video's audio to MP4.")
  if (!conversion.isValid) throw new Error("This video can't be converted to MP4 in this browser.")
  conversion.onProgress = emit
  await conversion.execute()
  return buffer ? new Blob([buffer.buffer!], { type: 'video/mp4' }) : null
}

serve({
  extract: async (args, emit) => {
    const result = await extract(args, emit)
    return { result, transfer: result ? [result.buffer] : [] }
  },
  render: async (args, emit) => ({ result: await render(args, emit) }),
})
