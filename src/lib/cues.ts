export type Word = { text: string; start: number; end: number }
export type Cue = { id: number; start: number; end: number; text: string }

/** One decoded model token: its text piece ("▁" marks a word start) and time span in seconds. */
export type Token = { piece: string; start: number; end: number }

const MAX_CHARS = 84 // two lines of 42, the usual subtitle limit
const MAX_SECONDS = 7
const MIN_SECONDS = 1
const LINGER = 0.25
const LONG_PAUSE = 1.5

const ABBREVIATIONS = /^(mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|e\.g|i\.e|inc|ltd|co)\.$/i

let nextId = 1
export const newCue = (start: number, end: number, text: string): Cue => ({ id: nextId++, start, end, text })

export function tokensToWords(tokens: Token[]): Word[] {
  const words: Word[] = []
  for (const { piece, start, end } of tokens) {
    if (/^<.*>$/.test(piece)) continue
    const text = piece.replaceAll('▁', '')
    const last = words.at(-1)
    if (piece.startsWith('▁') || !last) {
      words.push({ text, start, end })
    } else {
      last.text += text
      // Punctuation is often emitted late, inside the following silence.
      if (/[\p{L}\p{N}]/u.test(text)) last.end = Math.max(last.end, end)
    }
  }
  return words.filter((w) => w.text)
}

function endsSentence(word: Word, next: Word) {
  if (next.start - word.end > LONG_PAUSE) return true
  if (!/[.!?…]["'”’)\]]*$/.test(word.text) || ABBREVIATIONS.test(word.text)) return false
  return !/^\p{Ll}/u.test(next.text)
}

const textOf = (words: Word[]) => words.map((w) => w.text).join(' ')

/** Splits an over-long sentence near its middle, preferring clause punctuation and pauses. */
function splitLong(words: Word[]): Word[][] {
  const text = textOf(words)
  const seconds = words[words.length - 1].end - words[0].start
  if (words.length < 2 || (text.length <= MAX_CHARS && seconds <= MAX_SECONDS)) return [words]

  let best = 1
  let bestScore = -Infinity
  let chars = 0
  for (let i = 1; i < words.length; i++) {
    const prev = words[i - 1]
    chars += prev.text.length + 1
    const offCentre = Math.abs(chars / text.length - 0.5) * 2
    const clause = /[,;:—–]$/.test(prev.text) ? 0.5 : 0
    const pause = Math.min(0.5, Math.max(0, words[i].start - prev.end))
    const score = clause + pause - offCentre
    if (score > bestScore) {
      bestScore = score
      best = i
    }
  }
  return [...splitLong(words.slice(0, best)), ...splitLong(words.slice(best))]
}

/** Groups words into one cue per sentence, breaking up sentences too long to read at once. */
export function wordsToCues(words: Word[]): Cue[] {
  const groups: Word[][] = []
  let sentence: Word[] = []
  words.forEach((word, i) => {
    sentence.push(word)
    const next = words[i + 1]
    if (!next || endsSentence(word, next)) {
      groups.push(...splitLong(sentence))
      sentence = []
    }
  })
  return groups.map((group, i) => {
    const start = group[0].start
    const wanted = Math.max(group[group.length - 1].end + LINGER, start + MIN_SECONDS)
    const limit = groups[i + 1]?.[0].start ?? Infinity
    return newCue(start, Math.min(wanted, limit), textOf(group))
  })
}

export function cueAt(cues: Cue[], time: number): Cue | undefined {
  return cues.findLast((c) => time >= c.start && time < c.end && c.text.trim() !== '')
}

/** Splits a cue at a caret position, dividing its time in proportion to the text. */
export function splitCue(cue: Cue, caret: number): [Cue, Cue] | null {
  const at = caret > 0 && caret < cue.text.length ? caret : cue.text.indexOf(' ', cue.text.length / 2)
  const left = cue.text.slice(0, at).trim()
  const right = cue.text.slice(at).trim()
  if (at < 1 || !left || !right) return null
  const middle = cue.start + ((cue.end - cue.start) * left.length) / (left.length + right.length)
  return [newCue(cue.start, middle, left), newCue(middle, cue.end, right)]
}

export function formatTime(seconds: number, separator: ',' | '.' = '.'): string {
  const ms = Math.max(0, Math.round(seconds * 1000))
  const pad = (n: number, width = 2) => String(n).padStart(width, '0')
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}${separator}${pad(ms % 1000, 3)}`
}

/** Compact form for the editor: 1:02.35, or 1:01:02.35 past an hour. */
export function shortTime(seconds: number): string {
  const cs = Math.max(0, Math.round(seconds * 100))
  const h = Math.floor(cs / 360_000)
  const m = Math.floor(cs / 6000) % 60
  const s = `${String(Math.floor(cs / 100) % 60).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

/** Accepts "75.2", "1:15.2" or "0:01:15,200". Returns null when it is not a time. */
export function parseTime(input: string): number | null {
  const parts = input.trim().replace(',', '.').split(':')
  if (parts.length > 3 || !parts.every((p, i) => (i === parts.length - 1 ? /^\d+(\.\d*)?$/ : /^\d+$/).test(p))) return null
  return parts.reduce((total, p) => total * 60 + Number(p), 0)
}

/** Blank lines end a cue in both formats, so they cannot appear inside one. */
const cleanText = (text: string) => text.split('\n').map((l) => l.trim()).filter(Boolean).join('\n')

const printable = (cues: Cue[]) => cues.filter((c) => c.text.trim())

export const toSrt = (cues: Cue[]) =>
  printable(cues)
    .map((c, i) => `${i + 1}\n${formatTime(c.start, ',')} --> ${formatTime(c.end, ',')}\n${cleanText(c.text)}\n`)
    .join('\n')

export const toVtt = (cues: Cue[]) =>
  'WEBVTT\n\n' +
  printable(cues)
    .map((c) => {
      const text = cleanText(c.text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      return `${formatTime(c.start)} --> ${formatTime(c.end)}\n${text}\n`
    })
    .join('\n')
