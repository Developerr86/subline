import * as ort from 'onnxruntime-web/webgpu'
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url'
import ortModule from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url'
import { FILES, fetchModel, type Device } from '../lib/models.ts'
import { SAMPLE_RATE, STT_RATE, chunkAtPauses, toSpeechRate } from '../lib/pcm.ts'
import { tokensToWords, type Token, type Word } from '../lib/cues.ts'
import { serve } from '../lib/rpc.ts'

export type SttEvent =
  | { type: 'download'; loaded: number; total: number }
  | { type: 'warmup'; device: Device }
  | { type: 'progress'; done: number; text: string }
export type SttResult = { words: Word[]; device: Device; seconds: number }

const absolute = (url: string) => new URL(url, self.location.href).href
ort.env.wasm.wasmPaths = { wasm: absolute(ortWasm), mjs: absolute(ortModule) }
// Leave a core for the page itself; more than 8 threads stops helping this model.
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(8, navigator.hardwareConcurrency - 1)) : 1

const BLANK = 8192
const VOCAB = 8193
const DURATIONS = 5
const ENCODER_DIM = 1024
const STATE_SHAPE = [2, 1, 640]
const FRAME_SECONDS = 0.08
const MAX_TOKENS_PER_FRAME = 10

type Model = {
  device: Device
  preprocessor: ort.InferenceSession
  encoder: ort.InferenceSession
  decoder: ort.InferenceSession
  vocab: string[]
}
let model: Model | null = null

async function detectDevice(): Promise<Device> {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null)
  // A fallback adapter is a software rasteriser: slower than running WASM directly.
  return adapter && !adapter.info.isFallbackAdapter ? 'gpu' : 'cpu'
}

async function load(device: Device, emit: (e: SttEvent) => void): Promise<Model> {
  if (model?.device === device) return model
  if (model) {
    await Promise.all([model.preprocessor.release(), model.encoder.release(), model.decoder.release()])
    model = null
  }
  const files = [FILES.preprocessor, FILES.decoder, FILES.vocab, FILES.encoder[device]]
  const total = files.reduce((sum, f) => sum + f.bytes, 0)
  const loaded = files.map(() => 0)
  const [preprocessor, decoder, vocab, encoder] = await Promise.all(
    files.map((file, i) =>
      fetchModel(file, (bytes) => {
        loaded[i] = bytes
        emit({ type: 'download', loaded: loaded.reduce((a, b) => a + b, 0), total })
      }),
    ),
  )
  emit({ type: 'warmup', device })
  const wasm = { executionProviders: ['wasm'] }
  // The decoder runs hundreds of tiny sequential steps, so GPU round trips would dominate: keep it on CPU.
  model = {
    device,
    encoder: await ort.InferenceSession.create(encoder, device === 'gpu' ? { executionProviders: ['webgpu'] } : wasm),
    preprocessor: await ort.InferenceSession.create(preprocessor, wasm),
    decoder: await ort.InferenceSession.create(decoder, wasm),
    vocab: new TextDecoder()
      .decode(vocab)
      .split('\n')
      .map((line) => line.slice(0, line.lastIndexOf(' '))),
  }
  return model
}

function argmax(values: Float32Array, from: number, to: number) {
  let best = from
  for (let i = from + 1; i < to; i++) if (values[i] > values[best]) best = i
  return best - from
}

/** Runs one chunk of 16 kHz audio through the model with greedy TDT decoding. */
async function recognise(m: Model, audio: Float32Array<ArrayBuffer>, offset: number): Promise<Token[]> {
  const { features, features_lens } = await m.preprocessor.run({
    waveforms: new ort.Tensor('float32', audio, [1, audio.length]),
    waveforms_lens: new ort.Tensor('int64', BigInt64Array.of(BigInt(audio.length)), [1]),
  })
  const encoded = await m.encoder.run({ audio_signal: features, length: features_lens })
  const hidden = (await encoded.outputs.getData()) as Float32Array
  const stride = encoded.outputs.dims[2]
  const frames = Number(((await encoded.encoded_lengths.getData()) as BigInt64Array)[0])
  encoded.outputs.dispose()

  const tokens: Token[] = []
  const targetLength = new ort.Tensor('int32', Int32Array.of(1), [1])
  let h: ort.Tensor = new ort.Tensor('float32', new Float32Array(1280), STATE_SHAPE)
  let c: ort.Tensor = new ort.Tensor('float32', new Float32Array(1280), STATE_SHAPE)
  let last = BLANK
  let emitted = 0
  for (let t = 0; t < frames; ) {
    const frame = new Float32Array(ENCODER_DIM)
    for (let i = 0; i < ENCODER_DIM; i++) frame[i] = hidden[i * stride + t]
    const step = await m.decoder.run({
      encoder_outputs: new ort.Tensor('float32', frame, [1, ENCODER_DIM, 1]),
      targets: new ort.Tensor('int32', Int32Array.of(last), [1, 1]),
      target_length: targetLength,
      input_states_1: h,
      input_states_2: c,
    })
    const logits = step.outputs.data as Float32Array
    const token = argmax(logits, 0, VOCAB)
    let advance = argmax(logits, VOCAB, VOCAB + DURATIONS)
    if (token === BLANK) {
      advance = Math.max(1, advance)
    } else {
      const start = offset + t * FRAME_SECONDS
      tokens.push({ piece: m.vocab[token], start, end: start + Math.max(1, advance) * FRAME_SECONDS })
      last = token
      h = step.output_states_1
      c = step.output_states_2
      if (++emitted >= MAX_TOKENS_PER_FRAME) advance = Math.max(1, advance)
    }
    if (advance > 0) emitted = 0
    t += advance
  }
  return tokens
}

function isSilent(audio: Float32Array) {
  let peak = 0
  for (const v of audio) peak = Math.max(peak, Math.abs(v))
  return peak < 0.002
}

async function transcribe(
  { pcm, device: wanted }: { pcm: Int16Array; device: Device | 'auto' },
  emit: (e: SttEvent) => void,
): Promise<SttResult> {
  let device = wanted === 'auto' ? await detectDevice() : wanted
  const fallBack = async (error: unknown) => {
    if (device === 'cpu') throw error
    console.warn('WebGPU failed, continuing on the CPU', error)
    device = 'cpu'
    return load('cpu', emit)
  }

  let m = await load(device, emit).catch(fallBack)
  const started = performance.now()
  const words: Word[] = []
  emit({ type: 'progress', done: 0, text: '' })
  for (const [start, end] of chunkAtPauses(pcm)) {
    const audio = toSpeechRate(pcm, start, end)
    if (audio.length >= STT_RATE / 10 && !isSilent(audio)) {
      const offset = start / SAMPLE_RATE
      const tokens = await recognise(m, audio, offset).catch(async (error) => {
        m = await fallBack(error)
        return recognise(m, audio, offset)
      })
      words.push(...tokensToWords(tokens))
    }
    emit({ type: 'progress', done: end / pcm.length, text: words.slice(-12).map((w) => w.text).join(' ') })
  }
  return { words, device, seconds: (performance.now() - started) / 1000 }
}

serve({
  detect: async () => ({ result: await detectDevice() }),
  transcribe: async (args, emit) => ({ result: await transcribe(args, emit) }),
})
