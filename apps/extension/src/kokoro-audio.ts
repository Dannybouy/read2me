import type { WordTiming } from './messages.ts'

export const SAMPLE_RATE = 24_000

/** 16-bit little-endian mono PCM, ready for AudioContext.decodeAudioData. */
export function encodeWav(samples: Float32Array): ArrayBuffer {
  const bytes = samples.length * 2
  const buffer = new ArrayBuffer(44 + bytes)
  const view = new DataView(buffer)
  const tag = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
  }
  tag(0, 'RIFF')
  view.setUint32(4, 36 + bytes, true)
  tag(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, SAMPLE_RATE, true)
  view.setUint32(28, SAMPLE_RATE * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  tag(36, 'data')
  view.setUint32(40, bytes, true)
  for (let i = 0; i < samples.length; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(44 + i * 2, Math.round(x * (x < 0 ? 32768 : 32767)), true)
  }
  return buffer
}

export type WordTokenSpan = Pick<WordTiming, 'word' | 'charStart' | 'charEnd'> & {
  tokStart: number
  tokEnd: number
}

/** Token indices include the leading pad. Include both pads in the audio clock. */
export function wordTimings(
  spans: WordTokenSpan[],
  durations: ArrayLike<number | bigint>,
  samples: number,
  offsetSamples = 0,
): WordTiming[] {
  const frames = [0]
  for (let i = 0; i < durations.length; i++) frames.push(frames[i] + Number(durations[i]))
  const total = frames[durations.length]
  if (!(total > 0)) return []
  const time = (i: number) => {
    const position = frames[Math.min(i, durations.length)] / total
    return Number(((offsetSamples + position * samples) / SAMPLE_RATE).toFixed(3))
  }
  return spans.map(({ tokStart, tokEnd, ...source }) => ({
    ...source, start: time(tokStart), end: time(tokEnd),
  }))
}
