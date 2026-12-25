import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SAMPLE_RATE, chunkAtPauses, mix, toSpeechRate } from '../src/lib/pcm.ts'

const tone = (hz: number, seconds: number) =>
  Int16Array.from({ length: seconds * SAMPLE_RATE }, (_, i) => 16000 * Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE))
const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length)

test('downsampling keeps speech and rejects frequencies that would alias', () => {
  const at = (hz: number) => rms(toSpeechRate(tone(hz, 1), 4800, 43200))
  assert.ok(Math.abs(at(1000) - 0.345) < 0.01)
  assert.ok(at(12000) < 0.003)
})

test('chunks cover all audio and cut inside the pause', () => {
  const pcm = tone(300, 60)
  pcm.fill(0, 20 * SAMPLE_RATE, 20.5 * SAMPLE_RATE)
  const chunks = chunkAtPauses(pcm)
  assert.equal(chunks[0][0], 0)
  assert.equal(chunks.at(-1)![1], pcm.length)
  for (let i = 1; i < chunks.length; i++) assert.equal(chunks[i][0], chunks[i - 1][1])
  const cut = chunks[0][1] / SAMPLE_RATE
  assert.ok(cut > 20 && cut < 20.5)
})

test('mix blends between the two tracks', () => {
  const a = Int16Array.of(100, -100)
  const b = Int16Array.of(0, 0)
  assert.deepEqual([...mix(a, b, 0)], [100, -100])
  assert.deepEqual([...mix(a, b, 0.5)], [50, -50])
})
