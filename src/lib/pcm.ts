/** Audio is held as 48 kHz mono Int16 throughout: about 345 MB per hour, half of Float32. */
export const SAMPLE_RATE = 48_000
export const STT_RATE = 16_000

const clamp16 = (v: number) => (v > 32767 ? 32767 : v < -32768 ? -32768 : v)

/** Blends the original with the cleaned track. strength 0 = original, 1 = fully cleaned. */
export function mix(original: Int16Array, cleaned: Int16Array, strength: number): Int16Array<ArrayBuffer> {
  const out = new Int16Array(original.length)
  for (let i = 0; i < out.length; i++) {
    out[i] = clamp16(Math.round(original[i] + (cleaned[i] - original[i]) * strength))
  }
  return out
}

export function wavBlob(pcm: Int16Array<ArrayBuffer>, sampleRate = SAMPLE_RATE): Blob {
  const header = new DataView(new ArrayBuffer(44))
  const text = (offset: number, s: string) => [...s].forEach((c, i) => header.setUint8(offset + i, c.charCodeAt(0)))
  text(0, 'RIFF')
  header.setUint32(4, 36 + pcm.byteLength, true)
  text(8, 'WAVEfmt ')
  header.setUint32(16, 16, true)
  header.setUint16(20, 1, true)
  header.setUint16(22, 1, true)
  header.setUint32(24, sampleRate, true)
  header.setUint32(28, sampleRate * 2, true)
  header.setUint16(32, 2, true)
  header.setUint16(34, 16, true)
  text(36, 'data')
  header.setUint32(40, pcm.byteLength, true)
  return new Blob([header, pcm], { type: 'audio/wav' })
}

/** Peak amplitude (0..1) per bucket, for drawing the waveform. */
export function peaks(pcm: Int16Array, buckets: number): Float32Array {
  const out = new Float32Array(buckets)
  const size = pcm.length / buckets
  for (let b = 0; b < buckets; b++) {
    const end = Math.min(pcm.length, Math.floor((b + 1) * size))
    let max = 0
    // Sampling every 4th value is visually identical and keeps hour-long files instant.
    for (let i = Math.floor(b * size); i < end; i += 4) {
      const v = Math.abs(pcm[i])
      if (v > max) max = v
    }
    out[b] = max / 32768
  }
  return out
}

/** Windowed-sinc low-pass (7.5 kHz at 48 kHz) used before 3:1 decimation. */
const FIR = (() => {
  const taps = 63
  const cutoff = 7500 / SAMPLE_RATE
  const mid = (taps - 1) / 2
  const h = Float32Array.from({ length: taps }, (_, i) => {
    const x = i - mid
    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x)
    return sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (taps - 1)))
  })
  const sum = h.reduce((a, b) => a + b, 0)
  return h.map((v) => v / sum)
})()

/** Extracts [start, end) of 48 kHz audio as 16 kHz Float32 for the speech model. */
export function toSpeechRate(pcm: Int16Array, start: number, end: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(Math.floor((end - start) / 3))
  const mid = (FIR.length - 1) / 2
  for (let i = 0; i < out.length; i++) {
    const base = start + i * 3 - mid
    let sum = 0
    for (let k = 0; k < FIR.length; k++) sum += (pcm[base + k] ?? 0) * FIR[k]
    out[i] = sum / 32768
  }
  return out
}

/**
 * Splits audio into chunks the speech model can handle, cutting at the quietest
 * 200 ms between minSeconds and maxSeconds so that words are not sliced in half.
 */
export function chunkAtPauses(pcm: Int16Array, minSeconds = 14, maxSeconds = 24): [number, number][] {
  const step = SAMPLE_RATE / 50 // 20 ms energy frames
  const span = 10 // frames per 200 ms window
  const chunks: [number, number][] = []
  let start = 0
  while (pcm.length - start > maxSeconds * SAMPLE_RATE) {
    const first = start + minSeconds * SAMPLE_RATE
    const frames = Math.floor(((maxSeconds - minSeconds) * SAMPLE_RATE) / step)
    const energy = new Float64Array(frames)
    for (let f = 0; f < frames; f++) {
      let e = 0
      for (let i = first + f * step, stop = i + step; i < stop; i += 2) e += pcm[i] * pcm[i]
      energy[f] = e
    }
    let best = 0
    let bestEnergy = Infinity
    for (let f = 0; f + span <= frames; f++) {
      let e = 0
      for (let k = 0; k < span; k++) e += energy[f + k]
      if (e < bestEnergy) {
        bestEnergy = e
        best = f
      }
    }
    const cut = first + (best + span / 2) * step
    chunks.push([start, cut])
    start = cut
  }
  if (pcm.length > start) chunks.push([start, pcm.length])
  return chunks
}
