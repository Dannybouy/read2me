export type TextChunk = {
  text: string
  /** Natural pause after this chunk before the next chunk plays (ms). */
  pauseAfterMs: number
  /** Character offset where this chunk starts in the input text (-1 if not aligned). */
  startOffset: number
}

export type ChunkOptions = {
  /** Keep the very first chunk short so time-to-first-audio stays fast. */
  firstChunkMaxChars?: number
  /** Maximum characters for subsequent chunks. */
  maxChars?: number
  /** Minimum characters before combining a tiny leading sentence (e.g. "Note:") with the next. */
  minFirstChunkChars?: number
  /** Pause between chunks within the same paragraph (ms). */
  intraBlockPauseMs?: number
  /** Pause after the last chunk of a paragraph/block (ms). */
  paragraphPauseMs?: number
}

const DEFAULT_FIRST_CHUNK_MAX = 160
const DEFAULT_MAX_CHARS = 320
const DEFAULT_MIN_FIRST_CHUNK = 40
const DEFAULT_INTRA_PAUSE_MS = 90
const DEFAULT_PARAGRAPH_PAUSE_MS = 220

function segmentSentences(paragraph: string): string[] {
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' })
    const sentences: string[] = []
    for (const part of segmenter.segment(paragraph)) {
      const cleaned = part.segment.replace(/\s+/g, ' ').trim()
      if (cleaned) sentences.push(cleaned)
    }
    if (sentences.length > 0) return sentences
  }

  // Fallback sentence splitter if Intl.Segmenter is unavailable.
  return paragraph
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

/** Split an oversized sentence at clause punctuation or word boundaries. */
function splitOversizedSentence(sentence: string, maxChars: number): string[] {
  if (sentence.length <= maxChars) return [sentence]

  const result: string[] = []
  let remaining = sentence.trim()

  while (remaining.length > maxChars) {
    const slice = remaining.slice(0, maxChars + 1)

    // Prefer clause boundary (; : , — –) in the back half of the window.
    let splitAt = -1
    const minClausePos = Math.floor(maxChars * 0.4)
    for (let i = slice.length - 1; i >= minClausePos; i--) {
      const ch = slice[i]
      if (
        (ch === ';' || ch === ':' || ch === ',' || ch === '—' || ch === '–') &&
        (i + 1 === slice.length || /\s/.test(slice[i + 1] ?? ''))
      ) {
        splitAt = i + 1
        break
      }
    }

    // Otherwise fall back to the last whitespace boundary.
    if (splitAt === -1) {
      const lastSpace = slice.lastIndexOf(' ')
      if (lastSpace > 0) {
        splitAt = lastSpace
      } else {
        splitAt = maxChars
      }
    }

    const head = remaining.slice(0, splitAt).trim()
    if (head) result.push(head)
    remaining = remaining.slice(splitAt).trim()
  }

  if (remaining) result.push(remaining)
  return result
}

/**
 * Split text (a single Block or a multi-paragraph Selection) into fast-start TTS chunks.
 * Chunk 0 is intentionally kept short (typically the first sentence) so playback begins quickly,
 * while subsequent chunks pack sentences up to `maxChars` for smooth synthesis and prosody.
 */
export function chunkText(rawText: string, options: ChunkOptions = {}): TextChunk[] {
  const firstChunkMax = options.firstChunkMaxChars ?? DEFAULT_FIRST_CHUNK_MAX
  const maxChars = options.maxChars ?? DEFAULT_MAX_CHARS
  const minFirstChunk = options.minFirstChunkChars ?? DEFAULT_MIN_FIRST_CHUNK
  const intraPauseMs = options.intraBlockPauseMs ?? DEFAULT_INTRA_PAUSE_MS
  const paragraphPauseMs = options.paragraphPauseMs ?? DEFAULT_PARAGRAPH_PAUSE_MS

  const normalized = rawText.replace(/\r\n?/g, '\n').trim()
  if (!normalized) return []

  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean)

  const chunks: TextChunk[] = []
  let sourceCursor = 0

  for (const paragraph of paragraphs) {
    const rawSentences = segmentSentences(paragraph)
    const pieces: string[] = []
    let isFirstInStream = chunks.length === 0

    for (const sentence of rawSentences) {
      const limit = isFirstInStream && pieces.length === 0 ? firstChunkMax : maxChars
      const split = splitOversizedSentence(sentence, limit)
      pieces.push(...split)
    }

    const paraChunks: string[] = []
    let current = ''

    for (const piece of pieces) {
      const buildingFirstChunk = isFirstInStream && paraChunks.length === 0
      const limit = buildingFirstChunk ? firstChunkMax : maxChars

      if (!current) {
        current = piece
        // Keep chunk 0 to a single sentence unless it is very short.
        if (buildingFirstChunk && current.length >= minFirstChunk) {
          paraChunks.push(current)
          current = ''
          isFirstInStream = false
        }
        continue
      }

      if (current.length + 1 + piece.length <= limit) {
        current = `${current} ${piece}`
        if (buildingFirstChunk && current.length >= minFirstChunk) {
          paraChunks.push(current)
          current = ''
          isFirstInStream = false
        }
      } else {
        paraChunks.push(current)
        current = piece
        isFirstInStream = false
      }
    }

    if (current) {
      paraChunks.push(current)
    }

    paraChunks.forEach((text, idx) => {
      const isLastInParagraph = idx === paraChunks.length - 1
      const pos = normalized.indexOf(text, sourceCursor)
      const startOffset = pos >= 0 ? pos : -1
      if (pos >= 0) {
        sourceCursor = pos + text.length
      }
      chunks.push({
        text,
        pauseAfterMs: isLastInParagraph ? paragraphPauseMs : intraPauseMs,
        startOffset,
      })
    })
  }

  return chunks
}
