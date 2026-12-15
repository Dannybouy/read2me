import { describe, expect, it } from 'vitest'
import { chunkText } from './chunker.ts'

describe('chunkText', () => {
  it('returns empty list for blank input', () => {
    expect(chunkText('')).toEqual([])
    expect(chunkText('   \n\t  ')).toEqual([])
  })

  it('keeps chunk 0 to the first sentence for fast start and packs later sentences', () => {
    const text =
      'This opening sentence is long enough to begin speaking immediately. ' +
      'Second sentence continues the thought. ' +
      'Third sentence rounds out the paragraph nicely.'

    const chunks = chunkText(text, { firstChunkMaxChars: 160, maxChars: 240 })

    expect(chunks.length).toBe(2)
    expect(chunks[0]!.text).toBe(
      'This opening sentence is long enough to begin speaking immediately.',
    )
    expect(chunks[0]!.pauseAfterMs).toBe(90)
    expect(chunks[1]!.text).toBe(
      'Second sentence continues the thought. Third sentence rounds out the paragraph nicely.',
    )
    expect(chunks[1]!.pauseAfterMs).toBe(220)
  })

  it('preserves abbreviations like Dr. and U.S. without splitting mid-sentence', () => {
    const text =
      'Dr. Smith visited the U.S. capital in January to present his findings. He stayed for three days.'

    const chunks = chunkText(text, { firstChunkMaxChars: 160, maxChars: 240 })

    expect(chunks[0]!.text).toBe(
      'Dr. Smith visited the U.S. capital in January to present his findings.',
    )
    expect(chunks[1]!.text).toBe('He stayed for three days.')
  })

  it('splits oversized sentences cleanly at clause or word boundaries under limit', () => {
    const longSentence =
      'When building a local text to speech reader for modern web pages, ' +
      'you want playback to begin almost immediately, without waiting thirty seconds ' +
      'for an entire article to finish synthesizing in a single blocking request.'

    const chunks = chunkText(longSentence, { firstChunkMaxChars: 90, maxChars: 120 })

    expect(chunks.length).toBeGreaterThanOrEqual(2)
    expect(chunks[0]!.text.length).toBeLessThanOrEqual(90)
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i]!.text.length).toBeLessThanOrEqual(120)
    }
  })

  it('preserves paragraph boundaries with paragraph pauses', () => {
    const text =
      'First paragraph has a complete opening sentence here.\n\nSecond paragraph starts right after.'

    const chunks = chunkText(text)

    expect(chunks).toEqual([
      {
        text: 'First paragraph has a complete opening sentence here.',
        pauseAfterMs: 220,
        startOffset: 0,
      },
      {
        text: 'Second paragraph starts right after.',
        pauseAfterMs: 220,
        startOffset: 'First paragraph has a complete opening sentence here.\n\n'.length,
      },
    ])
  })
})
