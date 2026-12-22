import { expect, it } from 'vitest'
import { encodeWav, wordTimings } from './kokoro-audio.ts'

it('writes a mono 24 kHz RIFF/WAVE with clipped signed little-endian PCM', () => {
  const wav = encodeWav(new Float32Array([-2, -1, -0.5, 0, 0.5, 1, 2]))
  const view = new DataView(wav)
  const tag = (i: number, length: number) => new TextDecoder().decode(wav.slice(i, i + length))
  expect(wav.byteLength).toBe(58)
  expect(tag(0, 4)).toBe('RIFF')
  expect(view.getUint32(4, true)).toBe(50)
  expect(tag(8, 8)).toBe('WAVEfmt ')
  expect([16, 24, 28, 40].map(i => view.getUint32(i, true))).toEqual([16, 24000, 48000, 14])
  expect([20, 22, 32, 34].map(i => view.getUint16(i, true))).toEqual([1, 1, 2, 16])
  expect(tag(36, 4)).toBe('data')
  expect(Array.from({ length: 7 }, (_, i) => view.getInt16(44 + i * 2, true)))
    .toEqual([-32768, -32768, -16384, 0, 16384, 32767, 32767])
})

it('converts native token frames including pads and spaces to offset word times', () => {
  const spans = [
    { word: 'Hi', charStart: 1, charEnd: 3, tokStart: 1, tokEnd: 3 },
    { word: 'me', charStart: 5, charEnd: 7, tokStart: 4, tokEnd: 5 },
  ]
  const frames = BigInt64Array.of(1n, 2n, 1n, 1n, 3n, 2n)
  expect(wordTimings(spans, frames, 24000, 12000)).toEqual([
    { word: 'Hi', charStart: 1, charEnd: 3, start: 0.6, end: 0.9 },
    { word: 'me', charStart: 5, charEnd: 7, start: 1, end: 1.3 },
  ])
  expect(wordTimings(spans, [0, 0], 24000)).toEqual([])
})
