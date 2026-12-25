import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cueAt, newCue, parseTime, shortTime, splitCue, toSrt, toVtt, tokensToWords, wordsToCues, type Word } from '../src/lib/cues.ts'

const speak = (text: string, start = 0, pace = 0.3): Word[] =>
  text.split(' ').map((t, i) => ({ text: t, start: start + i * pace, end: start + i * pace + pace * 0.9 }))

test('tokens join into words and late punctuation does not extend them', () => {
  const words = tokensToWords([
    { piece: '▁co', start: 1, end: 1.1 },
    { piece: 'untry', start: 1.1, end: 1.4 },
    { piece: '.', start: 2, end: 2.1 },
    { piece: '▁Ask', start: 2.2, end: 2.4 },
    { piece: '<unk>', start: 2.4, end: 2.5 },
  ])
  assert.deepEqual(words, [
    { text: 'country.', start: 1, end: 1.4 },
    { text: 'Ask', start: 2.2, end: 2.4 },
  ])
})

test('one cue per sentence, ignoring abbreviations and decimals', () => {
  const cues = wordsToCues(speak('Dr. Smith paid 3.5 dollars. Was it enough? No. I left.'))
  assert.deepEqual(cues.map((c) => c.text), ['Dr. Smith paid 3.5 dollars.', 'Was it enough?', 'No.', 'I left.'])
})

test('long sentences split into readable cues without losing words or overlapping', () => {
  const text =
    'When the committee finally met in the spring, nobody could agree on the budget, the schedule or even the name of the project that they had all been working on.'
  const cues = wordsToCues(speak(text))
  assert.ok(cues.length > 1)
  assert.ok(cues.every((c) => c.text.length <= 84 && c.end > c.start))
  assert.equal(cues.map((c) => c.text).join(' '), text)
  for (let i = 1; i < cues.length; i++) assert.ok(cues[i - 1].end <= cues[i].start)
})

test('a long pause breaks a cue even without punctuation', () => {
  assert.equal(wordsToCues([...speak('hello there'), ...speak('and again', 5)]).length, 2)
})

test('time parsing and formatting', () => {
  assert.equal(parseTime('75.2'), 75.2)
  assert.equal(parseTime('1:15.2'), 75.2)
  assert.equal(parseTime('0:01:15,200'), 75.2)
  for (const bad of ['', 'abc', '1:', '1:2:3:4', '-3']) assert.equal(parseTime(bad), null)
  assert.equal(shortTime(62.349), '1:02.35')
  assert.equal(shortTime(3661.5), '1:01:01.50')
  assert.equal(shortTime(59.999), '1:00.00')
})

test('SRT and VTT output', () => {
  const cues = [newCue(0.5, 2, 'Hi\n\nyou'), newCue(2, 3, '   '), newCue(3661.0014, 3662, 'a < b & c')]
  assert.equal(
    toSrt(cues),
    '1\n00:00:00,500 --> 00:00:02,000\nHi\nyou\n\n2\n01:01:01,001 --> 01:01:02,000\na < b & c\n',
  )
  assert.ok(toVtt(cues).startsWith('WEBVTT\n\n00:00:00.500 --> 00:00:02.000\n'))
  assert.ok(toVtt(cues).includes('a &lt; b &amp; c'))
})

test('splitting and lookup', () => {
  const [a, b] = splitCue(newCue(0, 4, 'one two six ten'), 7)!
  assert.deepEqual([a.text, b.text, a.end, b.start], ['one two', 'six ten', 2, 2])
  assert.equal(splitCue(newCue(0, 1, 'word'), 0), null)
  assert.equal(cueAt([a, b], 2)?.id, b.id)
  assert.equal(cueAt([a, b], 4), undefined)
})
