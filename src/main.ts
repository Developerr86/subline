import '@fontsource-variable/instrument-sans/index.css'
import './style.css'
import * as engine from './engine.ts'
import { DEFAULT_STYLE, drawCaption, loadCaptionFont, type CaptionStyle } from './lib/caption.ts'
import { cueAt, newCue, parseTime, shortTime, splitCue, toSrt, toVtt, wordsToCues, type Cue } from './lib/cues.ts'
import type { Device } from './lib/models.ts'
import { mix, wavBlob } from './lib/pcm.ts'
import { CancelledError } from './lib/rpc.ts'
import { Timeline } from './timeline.ts'

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const video = $<HTMLVideoElement>('video')
const overlay = $<HTMLCanvasElement>('overlay')
const list = $<HTMLOListElement>('cues')
const cleanAudio = new Audio()

type Pcm = Int16Array<ArrayBuffer>
let file: File | null = null
let original: Pcm | null = null
let hasAudio = true
let cleaned: Pcm | null = null
/** What plays and exports when noise removal is on: original and cleaned blended by strength. */
let mixed: Pcm | null = null
let cues: Cue[] = []
let undoStack: Cue[][] = []
let unsaved = false
let busy = false
const style: CaptionStyle = { ...DEFAULT_STYLE }

const usingCleaned = () => mixed !== null && $<HTMLInputElement>('clean-on').checked

// ---------- Jobs ----------

function notify(message: string, isError = false) {
  const el = $('notice')
  el.textContent = message
  el.classList.toggle('error', isError)
  el.hidden = !message
}

function progress(label: string, done: number | null) {
  $('job-label').textContent = label
  const bar = $<HTMLProgressElement>('job-progress')
  if (done === null) bar.removeAttribute('value')
  else bar.value = done
  $('job-percent').textContent = done === null ? '' : `${Math.floor(done * 100)}%`
}

function refreshButtons() {
  const ready: Record<string, boolean> = {
    audio: hasAudio,
    cues: cues.some((c) => c.text.trim()),
    export: cues.some((c) => c.text.trim()) || usingCleaned(),
  }
  document.querySelectorAll<HTMLButtonElement>('[data-needs]').forEach((b) => {
    b.disabled = busy || !ready[b.dataset.needs!]
  })
  $<HTMLButtonElement>('change-file').disabled = busy
  $<HTMLButtonElement>('undo').disabled = undoStack.length === 0
}

/** Runs one long task at a time, with shared progress, cancel and error handling. */
async function job(label: string, task: () => Promise<void>) {
  if (busy) return
  busy = true
  notify('')
  progress(label, null)
  $('job').hidden = false
  refreshButtons()
  try {
    await task()
  } catch (error) {
    if (!(error instanceof CancelledError)) {
      console.error(error)
      notify(error instanceof Error ? error.message : String(error), true)
    }
  } finally {
    busy = false
    $('job').hidden = true
    refreshButtons()
  }
}
$('job-cancel').onclick = () => engine.cancelAll()

// ---------- Opening a video ----------

async function openFile(next: File) {
  if (busy) return
  if (unsaved && !confirm('Open another video? Your current subtitles will be discarded.')) return
  file = next
  original = cleaned = mixed = null
  hasAudio = true
  cues = []
  undoStack = []
  unsaved = false
  URL.revokeObjectURL(video.src)
  URL.revokeObjectURL(cleanAudio.src)
  cleanAudio.removeAttribute('src')
  video.src = URL.createObjectURL(next)
  $('file-name').textContent = next.name
  $('welcome').hidden = true
  $('editor').hidden = false
  $('bar-actions').hidden = false
  $('clean-options').hidden = true
  $('clean').hidden = false
  timeline.setAudio(null, 0)
  applyAudio()
  renderCues()
  await job('Reading audio', async () => {
    await ensureAudio()
  })
}

async function ensureAudio(): Promise<Pcm | null> {
  if (!original && file && hasAudio) {
    original = await engine.extractAudio(file, (done) => progress('Reading audio', done))
    hasAudio = original !== null && original.length > 0
    if (!hasAudio) {
      original = null
      notify('This video has no audio track, so there is no speech to transcribe. You can still add subtitles by hand.')
    }
    timeline.setAudio(original, video.duration || 0)
  }
  return original
}

const input = $<HTMLInputElement>('file')
$('drop').onclick = $('change-file').onclick = () => input.click()
input.onchange = () => {
  if (input.files?.[0]) openFile(input.files[0])
  input.value = ''
}
addEventListener('dragover', (e) => {
  e.preventDefault()
  document.body.classList.add('dragging')
})
addEventListener('dragleave', (e) => !e.relatedTarget && document.body.classList.remove('dragging'))
addEventListener('drop', (e) => {
  e.preventDefault()
  document.body.classList.remove('dragging')
  const dropped = e.dataTransfer?.files[0]
  if (dropped) openFile(dropped)
})
addEventListener('beforeunload', (e) => {
  if (unsaved || busy) e.preventDefault()
})

// ---------- Playback and preview ----------

const timeline = new Timeline($<HTMLCanvasElement>('timeline'), (time) => {
  video.currentTime = time
})

video.onloadedmetadata = () => {
  overlay.width = video.videoWidth
  overlay.height = video.videoHeight
  $('total').textContent = shortTime(video.duration)
  timeline.setAudio(mixed && usingCleaned() ? mixed : original, video.duration)
  drawFrame()
}
video.onerror = () => {
  if (video.src) notify("This browser can't play this video's format. Convert it to MP4 (H.264) and try again.", true)
}

let activeId: number | undefined
function drawFrame() {
  const time = video.currentTime
  const ctx = overlay.getContext('2d')!
  ctx.clearRect(0, 0, overlay.width, overlay.height)
  const cue = cueAt(cues, time)
  if (cue) drawCaption(ctx, overlay.width, overlay.height, cue.text, style)
  $('now').textContent = shortTime(time)
  timeline.setTime(time)

  if (cue?.id !== activeId) {
    list.querySelector('.active')?.classList.remove('active')
    activeId = cue?.id
    const row = list.querySelector<HTMLElement>(`[data-id="${activeId}"]`)
    row?.classList.add('active')
    // Follow playback, but never scroll away from a line being edited.
    if (row && !list.contains(document.activeElement)) row.scrollIntoView({ block: 'nearest' })
  }
}

/** The cleaned track plays in its own element, so keep it locked to the video clock. */
function syncAudio() {
  if (!usingCleaned()) return
  if (Math.abs(cleanAudio.currentTime - video.currentTime) > 0.06) cleanAudio.currentTime = video.currentTime
  if (cleanAudio.paused !== video.paused) {
    if (video.paused) cleanAudio.pause()
    else if (video.currentTime < cleanAudio.duration) cleanAudio.play().catch(() => {})
  }
}

function tick() {
  drawFrame()
  syncAudio()
  if (!video.paused) requestAnimationFrame(tick)
}
video.onplay = () => {
  $('play').textContent = 'Pause'
  tick()
}
video.onpause = () => {
  $('play').textContent = 'Play'
  syncAudio()
}
video.onseeking = video.onseeked = () => {
  drawFrame()
  syncAudio()
}
const togglePlay = () => (video.paused ? video.play().catch(() => {}) : video.pause())
$('play').onclick = togglePlay
$('video').onclick = togglePlay
$<HTMLInputElement>('volume').oninput = (e) => {
  video.volume = cleanAudio.volume = Number((e.target as HTMLInputElement).value)
}
addEventListener('keydown', (e) => {
  const target = e.target as HTMLElement
  if (e.code !== 'Space' || $('editor').hidden || target.closest('button, input, select, textarea')) return
  e.preventDefault()
  togglePlay()
})

// ---------- Noise removal ----------

function applyAudio() {
  const on = usingCleaned()
  video.muted = on
  if (!on) cleanAudio.pause()
  else syncAudio()
  timeline.setAudio(on ? mixed : original, video.duration || 0)
  $<HTMLInputElement>('strength').disabled = !on
  refreshButtons()
}

function updateMix() {
  if (!original || !cleaned) return
  mixed = mix(original, cleaned, Number($<HTMLInputElement>('strength').value))
  URL.revokeObjectURL(cleanAudio.src)
  cleanAudio.src = URL.createObjectURL(wavBlob(mixed))
  applyAudio()
}

$('clean').onclick = () =>
  job('Removing background noise', async () => {
    const pcm = await ensureAudio()
    if (!pcm) return
    cleaned = await engine.denoise(pcm, (done) => progress('Removing background noise', done))
    $<HTMLInputElement>('clean-on').checked = true
    $('clean').hidden = true
    $('clean-options').hidden = false
    updateMix()
  })
$('clean-on').onchange = applyAudio
$('strength').onchange = updateMix

// ---------- Transcription ----------

$('generate').onclick = () => {
  if (cues.length && !confirm('Generate again? This replaces the current subtitles. You can undo it.')) return
  job('Starting the speech model', async () => {
    const pcm = await ensureAudio()
    if (!pcm) return
    // Ask the browser not to evict the cached model; refusal is harmless.
    navigator.storage?.persist?.().catch(() => {})
    // Always listen to the original audio: enhancement removes cues that recognisers rely on.
    const { words, device, seconds } = await engine.transcribe(
      pcm,
      $<HTMLSelectElement>('device').value as Device | 'auto',
      (e) => {
        if (e.type === 'download') {
          const mb = (n: number) => Math.round(n / 1e6)
          progress(`Loading speech model, ${mb(e.loaded)} of ${mb(e.total)} MB`, e.loaded / e.total)
        } else if (e.type === 'warmup') {
          progress(`Preparing the model on your ${e.device.toUpperCase()}`, null)
        } else {
          progress(e.text ? `Transcribing: ${e.text}` : 'Transcribing', e.done)
        }
      },
    )
    if (!words.length) return notify('No speech was found in this video.')
    remember()
    cues = wordsToCues(words)
    cuesChanged()
    renderCues()
    const count = `${cues.length} subtitle${cues.length === 1 ? '' : 's'}`
    notify(`Generated ${count} in ${seconds.toFixed(1)} seconds on your ${device.toUpperCase()}.`)
  })
}

// ---------- Editing ----------

function remember(snapshot = structuredClone(cues)) {
  undoStack.push(snapshot)
  if (undoStack.length > 100) undoStack.shift()
}

function cuesChanged() {
  unsaved = cues.length > 0
  activeId = undefined
  timeline.setCues(cues)
  refreshButtons()
  drawFrame()
}

function cueRow(cue: Cue, index: number) {
  const li = document.createElement('li')
  li.className = 'cue'
  li.dataset.id = String(cue.id)
  li.innerHTML = `
    <div class="cue-times">
      <input data-field="start" inputmode="decimal" aria-label="Start time" />
      <input data-field="end" inputmode="decimal" aria-label="End time" />
    </div>
    <textarea data-field="text" rows="1" aria-label="Subtitle ${index + 1}"></textarea>
    <div class="cue-actions">
      <button type="button" data-action="split" title="Splits at the text cursor">Split</button>
      <button type="button" data-action="merge">Merge with next</button>
      <button type="button" data-action="delete">Delete</button>
    </div>`
  li.querySelector<HTMLInputElement>('[data-field=start]')!.value = shortTime(cue.start)
  li.querySelector<HTMLInputElement>('[data-field=end]')!.value = shortTime(cue.end)
  li.querySelector('textarea')!.value = cue.text
  li.querySelector<HTMLButtonElement>('[data-action=merge]')!.disabled = index === cues.length - 1
  return li
}

function renderCues() {
  list.replaceChildren(...cues.map(cueRow))
  $('cues-empty').hidden = cues.length > 0
  $('generate').textContent = cues.length ? 'Regenerate' : 'Generate subtitles'
  $('generate').classList.toggle('primary', cues.length === 0)
  timeline.setCues(cues)
  activeId = undefined
  refreshButtons()
  drawFrame()
}

const rowCue = (target: EventTarget | null) => {
  const id = Number((target as HTMLElement).closest<HTMLElement>('.cue')?.dataset.id)
  return cues.find((c) => c.id === id)
}

let beforeEdit: Cue[] | null = null
list.addEventListener('focusin', (e) => {
  const cue = rowCue(e.target)
  if (!cue || !(e.target as HTMLElement).dataset.field) return
  beforeEdit = structuredClone(cues)
  // Show the line being edited, so changes are visible in the preview as you type.
  if (video.paused && cueAt(cues, video.currentTime) !== cue) video.currentTime = cue.start + 0.001
})

list.addEventListener('input', (e) => {
  const el = e.target as HTMLTextAreaElement
  const cue = rowCue(el)
  if (!cue || el.dataset.field !== 'text') return
  cue.text = el.value
  cuesChanged()
})

list.addEventListener('change', (e) => {
  const el = e.target as HTMLInputElement
  const cue = rowCue(el)
  if (!cue || !beforeEdit) return
  const field = el.dataset.field
  if (field === 'start' || field === 'end') {
    const time = parseTime(el.value)
    const valid = time !== null && (field === 'start' ? time < cue.end : time > cue.start)
    if (!valid) {
      el.value = shortTime(cue[field])
      return notify('Enter a time like 1:02.50, with the start before the end.', true)
    }
    notify('')
    cue[field] = time
    el.value = shortTime(time)
    const sorted = cues.toSorted((a, b) => a.start - b.start)
    const moved = sorted.some((c, i) => c !== cues[i])
    cues = sorted
    if (moved) renderCues()
  }
  remember(beforeEdit)
  beforeEdit = structuredClone(cues)
  cuesChanged()
})

list.addEventListener('click', (e) => {
  const action = (e.target as HTMLElement).dataset.action
  const cue = rowCue(e.target)
  if (!action || !cue) return
  const index = cues.indexOf(cue)
  let replacement: Cue[]
  let removed = 1
  if (action === 'split') {
    const caret = (e.target as HTMLElement).closest('.cue')!.querySelector('textarea')!.selectionStart
    const halves = splitCue(cue, caret)
    if (!halves) return notify('This subtitle has only one word, so it can’t be split.')
    replacement = halves
  } else if (action === 'merge') {
    const next = cues[index + 1]
    replacement = [newCue(cue.start, Math.max(cue.end, next.end), `${cue.text.trim()} ${next.text.trim()}`)]
    removed = 2
  } else {
    replacement = []
  }
  remember()
  cues.splice(index, removed, ...replacement)
  cuesChanged()
  renderCues()
})

$('add').onclick = () => {
  const start = video.currentTime
  const next = cues.find((c) => c.start > start)
  const cue = newCue(start, Math.max(start + 0.5, Math.min(start + 2, next?.start ?? Infinity)), '')
  remember()
  cues = [...cues, cue].sort((a, b) => a.start - b.start)
  cuesChanged()
  renderCues()
  list.querySelector<HTMLTextAreaElement>(`[data-id="${cue.id}"] textarea`)?.focus()
}

$('undo').onclick = () => {
  const previous = undoStack.pop()
  if (!previous) return
  cues = previous
  cuesChanged()
  renderCues()
}

// ---------- Style ----------

for (const key of ['size', 'offset', 'background', 'color'] as const) {
  const el = $<HTMLInputElement>(`style-${key}`)
  el.value = String(style[key])
  el.oninput = () => {
    Object.assign(style, { [key]: typeof style[key] === 'number' ? Number(el.value) : el.value })
    drawFrame()
  }
}
loadCaptionFont().then(drawFrame, (e) => console.warn('Caption font failed to load', e))

// ---------- Output ----------

const baseName = () => file!.name.replace(/\.[^.]+$/, '')

function download(blob: Blob, name: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
}

$('save-srt').onclick = () => {
  download(new Blob([toSrt(cues)], { type: 'application/x-subrip' }), `${baseName()}.srt`)
  unsaved = false
}
$('save-vtt').onclick = () => {
  download(new Blob([toVtt(cues)], { type: 'text/vtt' }), `${baseName()}.vtt`)
  unsaved = false
}

type SavePicker = (options: object) => Promise<FileSystemFileHandle>
$('export').onclick = async () => {
  if (!file || busy) return
  if (!('VideoEncoder' in window)) return notify("This browser can't encode video. Use the latest Chrome or Edge.", true)
  const name = `${baseName()} subtitled.mp4`
  const picker = (window as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker
  let handle: FileSystemFileHandle | null = null
  if (picker) {
    try {
      handle = await picker({ suggestedName: name, types: [{ description: 'MP4 video', accept: { 'video/mp4': ['.mp4'] } }] })
    } catch (error) {
      if ((error as Error).name === 'AbortError') return
      // Some contexts expose the picker but refuse it; fall back to a normal download.
    }
  }
  video.pause()
  await job('Rendering video', async () => {
    const started = performance.now()
    const pcm = usingCleaned() ? mixed : null
    const blob = await engine.renderVideo({ file: file!, cues, style, pcm, handle }, (done) => progress('Rendering video', done))
    if (blob) download(blob, name)
    unsaved = false
    notify(`Saved ${handle?.name ?? name} in ${((performance.now() - started) / 1000).toFixed(1)} seconds.`)
  })
}

refreshButtons()
