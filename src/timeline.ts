import type { Cue } from './lib/cues.ts'
import { shortTime } from './lib/cues.ts'
import { peaks } from './lib/pcm.ts'

/** Whole-video strip: waveform, one block per cue, and a draggable playhead. */
export class Timeline {
  #canvas: HTMLCanvasElement
  #ctx: CanvasRenderingContext2D
  #pcm: Int16Array | null = null
  #peaks: Float32Array | null = null
  #duration = 0
  #cues: Cue[] = []
  #time = 0

  constructor(canvas: HTMLCanvasElement, onSeek: (time: number) => void) {
    this.#canvas = canvas
    this.#ctx = canvas.getContext('2d')!
    const seek = (e: PointerEvent) => {
      const box = canvas.getBoundingClientRect()
      onSeek(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * this.#duration)
    }
    canvas.addEventListener('pointerdown', (e) => {
      canvas.setPointerCapture(e.pointerId)
      seek(e)
    })
    canvas.addEventListener('pointermove', (e) => canvas.hasPointerCapture(e.pointerId) && seek(e))
    canvas.addEventListener('keydown', (e) => {
      const to = { ArrowLeft: this.#time - 1, ArrowRight: this.#time + 1, Home: 0, End: this.#duration }[e.key]
      if (to === undefined) return
      e.preventDefault()
      onSeek(Math.min(this.#duration, Math.max(0, to)))
    })
    new ResizeObserver(() => {
      canvas.width = Math.round(canvas.clientWidth * devicePixelRatio)
      canvas.height = Math.round(canvas.clientHeight * devicePixelRatio)
      this.#measure()
      this.draw()
    }).observe(canvas)
  }

  setAudio(pcm: Int16Array | null, duration: number) {
    this.#pcm = pcm
    this.#duration = duration
    this.#canvas.setAttribute('aria-valuemax', String(Math.round(duration)))
    this.#measure()
    this.draw()
  }

  setCues(cues: Cue[]) {
    this.#cues = cues
    this.draw()
  }

  setTime(time: number) {
    this.#time = time
    this.#canvas.setAttribute('aria-valuenow', String(Math.round(time)))
    this.#canvas.setAttribute('aria-valuetext', shortTime(time))
    this.draw()
  }

  #measure() {
    const buckets = Math.floor(this.#canvas.width / (3 * devicePixelRatio))
    this.#peaks = this.#pcm?.length && buckets > 0 ? peaks(this.#pcm, buckets) : null
  }

  draw() {
    const { width, height } = this.#canvas
    const ctx = this.#ctx
    const dpr = devicePixelRatio
    ctx.clearRect(0, 0, width, height)
    if (!this.#duration) return
    const x = (time: number) => (time / this.#duration) * width
    const waveHeight = height - 22 * dpr

    if (this.#peaks && this.#pcm) {
      const audioWidth = x(this.#pcm.length / 48_000)
      const step = audioWidth / this.#peaks.length
      ctx.fillStyle = '#7d8796'
      this.#peaks.forEach((peak, i) => {
        // Square root lifts quiet speech and room noise into view.
        const h = Math.max(dpr, Math.sqrt(peak) * (waveHeight - 8 * dpr))
        ctx.fillRect(i * step, (waveHeight - h) / 2 + 2 * dpr, Math.max(1, step - dpr), h)
      })
    }
    for (const cue of this.#cues) {
      const active = this.#time >= cue.start && this.#time < cue.end
      ctx.fillStyle = active ? '#ffd84a' : '#94803a'
      ctx.fillRect(x(cue.start), height - 16 * dpr, Math.max(dpr, x(cue.end) - x(cue.start) - dpr), 10 * dpr)
    }
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(Math.min(width - 2 * dpr, x(this.#time)), 0, 2 * dpr, height)
  }
}
