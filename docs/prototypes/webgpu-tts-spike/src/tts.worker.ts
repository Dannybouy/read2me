import { AutoTokenizer, StyleTextToSpeech2Model, Tensor } from '@huggingface/transformers'
import { phonemize } from 'phonemizer'
import type { DeviceKind, DtypeKind, WordTiming, WorkerRequest, WorkerResponse } from './types.ts'

const MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX-timestamped'
const VOICE_BASE_URL =
  'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX-timestamped/resolve/main/voices'
const SAMPLE_RATE = 24_000
const STYLE_DIM = 256
const MAX_CONTENT_TOKENS = 508 // Leave room for leading + trailing `$` pad tokens (max 512)

const PUNCT_CHARS = ';:,.!?¡¿—…"«»“”(){}[]'
const PUNCT_SPLIT_RE = new RegExp(
  `(\\s*[${PUNCT_CHARS.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}]+\\s*)+`,
  'g',
)

let model: StyleTextToSpeech2Model | null = null
let tokenizer: Awaited<ReturnType<typeof AutoTokenizer.from_pretrained>> | null = null
let activeConfig: { device: DeviceKind; dtype: DtypeKind } | null = null
const voiceCache = new Map<string, Float32Array>()

const workerSelf = self as unknown as {
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void
}

function post(msg: WorkerResponse, transfer: Transferable[] = []): void {
  workerSelf.postMessage(msg, transfer)
}

function normalizeWord(raw: string): string {
  return raw
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '')
}

function normalizeForPhonemizer(text: string): string {
  return text
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\bD[Rr]\.(?= [A-Z])/g, 'Doctor')
    .replace(/\b(?:Mr\.|MR\.(?= [A-Z]))/g, 'Mister')
    .replace(/\b(?:Ms\.|MS\.(?= [A-Z]))/g, 'Miss')
    .replace(/\b(?:Mrs\.|MRS\.(?= [A-Z]))/g, 'Mrs')
    .replace(/\betc\.(?! [A-Z])/gi, 'etc')
    .replace(/(?<=\d),(?=\d)/g, '')
    .replace(/(?<=\d)-(?=\d)/g, ' to ')
}

function cleanPhonemes(ipa: string, lang: 'a' | 'b'): string {
  let out = ipa
    .replace(/kəkˈoːɹoʊ/g, 'kˈoʊkəɹoʊ')
    .replace(/kəkˈɔːɹəʊ/g, 'kˈəʊkəɹəʊ')
    .replace(/ʲ/g, 'j')
    .replace(/r/g, 'ɹ')
    .replace(/x/g, 'k')
    .replace(/ɬ/g, 'l')
    .replace(/(?<=[a-zɹː])(?=hˈʌndɹɪd)/g, ' ')
    .replace(/ z(?=[;:,.!?¡¿—…"«»“” ]|$)/g, 'z')
  if (lang === 'a') {
    out = out.replace(/(?<=nˈaɪn)ti(?!ː)/g, 'di')
  }
  return out.trim()
}

async function loadVoice(voice: string): Promise<Float32Array> {
  const cached = voiceCache.get(voice)
  if (cached) return cached

  const url = `${VOICE_BASE_URL}/${voice}.bin`
  let cache: Cache | undefined
  try {
    cache = await caches.open('read2me-kokoro-voices')
    const match = await cache.match(url)
    if (match) {
      const buf = new Float32Array(await match.arrayBuffer())
      voiceCache.set(voice, buf)
      return buf
    }
  } catch {
    // Cache Storage unavailable in some contexts; fall back to direct fetch.
  }

  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`Failed to fetch voice "${voice}" (${response.status})`)
  }
  const buffer = await response.arrayBuffer()
  if (cache) {
    try {
      await cache.put(url, new Response(buffer, { headers: response.headers }))
    } catch {
      // Non-fatal cache write error.
    }
  }
  const floatData = new Float32Array(buffer)
  voiceCache.set(voice, floatData)
  return floatData
}

type TextSpan = {
  text: string
  charStart: number
  charEnd: number
}

function splitIntoChunks(text: string): TextSpan[] {
  const spans: TextSpan[] = []
  if (typeof Intl.Segmenter === 'function') {
    const seg = new Intl.Segmenter('en', { granularity: 'sentence' })
    for (const part of seg.segment(text)) {
      const leading = part.segment.length - part.segment.trimStart().length
      const trimmed = part.segment.trim()
      if (!trimmed) continue
      const charStart = part.index + leading
      spans.push({ text: trimmed, charStart, charEnd: charStart + trimmed.length })
    }
  } else {
    const trimmed = text.trim()
    const start = text.indexOf(trimmed)
    if (trimmed) spans.push({ text: trimmed, charStart: start, charEnd: start + trimmed.length })
  }

  // Sub-split very long sentences so no single ONNX call exceeds 512 tokens.
  const MAX_CHARS = 340
  const bounded: TextSpan[] = []
  for (const span of spans) {
    if (span.text.length <= MAX_CHARS) {
      bounded.push(span)
      continue
    }
    let offset = 0
    while (offset < span.text.length) {
      let end = Math.min(offset + MAX_CHARS, span.text.length)
      if (end < span.text.length) {
        const lastSpace = span.text.lastIndexOf(' ', end)
        if (lastSpace > offset + 60) end = lastSpace
      }
      const slice = span.text.slice(offset, end)
      const lead = slice.length - slice.trimStart().length
      const clean = slice.trim()
      if (clean) {
        bounded.push({
          text: clean,
          charStart: span.charStart + offset + lead,
          charEnd: span.charStart + offset + lead + clean.length,
        })
      }
      offset = end
    }
  }
  return bounded
}

type WordTokenSpan = {
  word: string
  charStart: number
  charEnd: number
  tokStart: number // 0-based index into full input_ids (includes leading `$`)
  tokEnd: number   // exclusive
}

function tokenizeFragment(
  tok: NonNullable<typeof tokenizer>,
  fragment: string,
): number[] {
  if (!fragment) return []
  const encoded = tok(fragment, { add_special_tokens: false })
  const raw = encoded.input_ids.data as BigInt64Array | Int32Array | number[]
  const ids: number[] = []
  for (let i = 0; i < raw.length; i++) {
    ids.push(Number(raw[i]))
  }
  return ids
}

async function phonemizeChunkWithWordSpans(
  span: TextSpan,
  lang: 'a' | 'b',
  tok: NonNullable<typeof tokenizer>,
): Promise<{ tokenIds: number[]; wordSpans: WordTokenSpan[] }> {
  const espeakLang = lang === 'a' ? 'en-us' : 'en'
  const text = span.text

  // Split into alternating non-punctuation text runs and punctuation/whitespace separators.
  const parts: Array<{ isPunct: boolean; text: string; offset: number }> = []
  let cursor = 0
  for (const match of text.matchAll(PUNCT_SPLIT_RE)) {
    const idx = match.index ?? 0
    if (cursor < idx) {
      parts.push({ isPunct: false, text: text.slice(cursor, idx), offset: cursor })
    }
    if (match[0].length > 0) {
      parts.push({ isPunct: true, text: match[0], offset: idx })
    }
    cursor = idx + match[0].length
  }
  if (cursor < text.length) {
    parts.push({ isPunct: false, text: text.slice(cursor), offset: cursor })
  }

  const contentIds: number[] = []
  const wordSpans: WordTokenSpan[] = []

  const appendFragment = (frag: string): { start: number; end: number } => {
    const ids = tokenizeFragment(tok, frag)
    const start = contentIds.length + 1 // +1 for leading `$`
    for (const id of ids) {
      if (contentIds.length >= MAX_CONTENT_TOKENS) break
      contentIds.push(id)
    }
    const end = contentIds.length + 1
    return { start, end }
  }

  for (const part of parts) {
    if (part.isPunct) {
      const mapped = part.text.replace(/\(/g, '«').replace(/\)/g, '»')
      appendFragment(mapped)
      continue
    }

    // Collect source words in this run with exact character offsets.
    const words: Array<{ raw: string; clean: string; charStart: number; charEnd: number }> = []
    for (const m of part.text.matchAll(/\S+/g)) {
      const idx = m.index ?? 0
      const raw = m[0]
      const clean = normalizeWord(raw)
      const leadingNonWord = raw.search(/[A-Za-z0-9]/)
      const startDelta = leadingNonWord >= 0 ? leadingNonWord : 0
      const wordCharStart = span.charStart + part.offset + idx + startDelta
      const wordCharEnd = clean ? wordCharStart + clean.length : wordCharStart + raw.length
      words.push({
        raw,
        clean: clean || raw,
        charStart: wordCharStart,
        charEnd: wordCharEnd,
      })
    }

    if (words.length === 0) continue

    // Try clause-level phonemization first for natural connected-speech prosody.
    const normalizedClause = normalizeForPhonemizer(part.text)
    const clauseIpaRaw = (await phonemize(normalizedClause, espeakLang)).join(' ')
    const clauseIpa = cleanPhonemes(clauseIpaRaw, lang)
    const ipaTokens = clauseIpa ? clauseIpa.split(/\s+/).filter(Boolean) : []

    if (ipaTokens.length === words.length) {
      // Exact 1-to-1 match between source words and phonemized tokens!
      for (let i = 0; i < words.length; i++) {
        if (i > 0) appendFragment(' ')
        const { start, end } = appendFragment(ipaTokens[i])
        if (end > start) {
          wordSpans.push({
            word: words[i].clean,
            charStart: words[i].charStart,
            charEnd: words[i].charEnd,
            tokStart: start,
            tokEnd: end,
          })
        }
      }
    } else {
      // Fallback for numbers / abbreviations / hyphens that expand to multiple IPA words:
      // phonemize each word individually so every source word retains exact alignment.
      for (let i = 0; i < words.length; i++) {
        if (i > 0) appendFragment(' ')
        const wNorm = normalizeForPhonemizer(words[i].raw)
        const wIpa = cleanPhonemes((await phonemize(wNorm, espeakLang)).join(' '), lang)
        const { start, end } = appendFragment(wIpa)
        if (end > start) {
          wordSpans.push({
            word: words[i].clean,
            charStart: words[i].charStart,
            charEnd: words[i].charEnd,
            tokStart: start,
            tokEnd: end,
          })
        }
      }
    }
  }

  return {
    tokenIds: [0, ...contentIds, 0],
    wordSpans,
  }
}

async function handleLoad(device: DeviceKind, dtype: DtypeKind): Promise<void> {
  const t0 = performance.now()
  let downloadedBytes = 0
  const fileTotals = new Map<string, number>()

  if (model && typeof (model as unknown as { dispose?: () => Promise<void> }).dispose === 'function') {
    try {
      await (model as unknown as { dispose: () => Promise<void> }).dispose()
    } catch {
      // Ignore dispose errors on switch.
    }
  }
  model = null
  tokenizer = null
  activeConfig = null

  const progressCallback = (info: {
    status?: string
    file?: string
    progress?: number
    loaded?: number
    total?: number
  }) => {
    if (info.file && typeof info.loaded === 'number') {
      const prev = fileTotals.get(info.file) ?? 0
      if (info.loaded > prev) {
        downloadedBytes += info.loaded - prev
        fileTotals.set(info.file, info.loaded)
      }
    }
    post({
      type: 'progress',
      file: info.file ?? MODEL_ID,
      status: info.status ?? 'loading',
      progress: info.progress,
      loaded: info.loaded,
      total: info.total,
    })
  }

  const [loadedModel, loadedTokenizer] = await Promise.all([
    StyleTextToSpeech2Model.from_pretrained(MODEL_ID, {
      dtype,
      device,
      progress_callback: progressCallback,
    }),
    AutoTokenizer.from_pretrained(MODEL_ID, {
      progress_callback: progressCallback,
    }),
  ])

  model = loadedModel
  tokenizer = loadedTokenizer
  activeConfig = { device, dtype }

  post({
    type: 'loaded',
    device,
    dtype,
    loadMs: Math.round(performance.now() - t0),
    downloadedBytes,
  })
}

async function handleSynthesize(
  id: number,
  text: string,
  voice: string,
  speed: number,
): Promise<void> {
  if (!model || !tokenizer || !activeConfig) {
    throw new Error('Model is not loaded yet.')
  }

  const lang: 'a' | 'b' = voice.startsWith('b') ? 'b' : 'a'
  const voiceData = await loadVoice(voice)
  const chunks = splitIntoChunks(text)
  if (chunks.length === 0) {
    throw new Error('Please enter some non-empty text.')
  }

  const audioChunks: Float32Array[] = []
  const allTimings: WordTiming[] = []
  let totalSamples = 0
  let totalPhonemizeMs = 0
  let totalInferMs = 0
  let hasDurations = false
  let outputKeys: string[] = []

  for (const chunk of chunks) {
    const p0 = performance.now()
    const { tokenIds, wordSpans } = await phonemizeChunkWithWordSpans(chunk, lang, tokenizer)
    totalPhonemizeMs += performance.now() - p0

    if (tokenIds.length <= 2) continue

    const numTokens = Math.min(Math.max(tokenIds.length - 2, 0), 509)
    const styleOffset = numTokens * STYLE_DIM
    const styleSlice = voiceData.slice(styleOffset, styleOffset + STYLE_DIM)

    const inputIdsBigInt = BigInt64Array.from(tokenIds, (n) => BigInt(n))
    const inputs = {
      input_ids: new Tensor('int64', inputIdsBigInt, [1, tokenIds.length]),
      style: new Tensor('float32', styleSlice, [1, STYLE_DIM]),
      speed: new Tensor('float32', new Float32Array([speed]), [1]),
    }

    const i0 = performance.now()
    const out = (await model(inputs)) as Record<string, Tensor>
    totalInferMs += performance.now() - i0

    outputKeys = Object.keys(out)
    const waveformTensor = out.waveform
    if (!waveformTensor) {
      throw new Error(`Model output missing "waveform" (got keys: ${outputKeys.join(', ')})`)
    }

    const rawWave = waveformTensor.data as Float32Array
    const chunkAudio = new Float32Array(rawWave.length)
    chunkAudio.set(rawWave)
    const chunkDurationSec = chunkAudio.length / SAMPLE_RATE
    const chunkOffsetSec = totalSamples / SAMPLE_RATE

    const durTensor = out.durations ?? out.pred_dur
    if (durTensor && durTensor.data) {
      hasDurations = true
      const rawDur = durTensor.data as ArrayLike<number | bigint>
      const frames: number[] = new Array(rawDur.length)
      let totalFrames = 0
      for (let i = 0; i < rawDur.length; i++) {
        const val = Number(rawDur[i])
        frames[i] = val
        totalFrames += val
      }

      if (totalFrames > 0) {
        const secPerFrame = chunkDurationSec / totalFrames
        const tokenStarts: number[] = new Array(frames.length + 1)
        let acc = 0
        for (let i = 0; i < frames.length; i++) {
          tokenStarts[i] = acc * secPerFrame
          acc += frames[i]
        }
        tokenStarts[frames.length] = chunkDurationSec

        for (const ws of wordSpans) {
          const sIdx = Math.min(ws.tokStart, frames.length)
          const eIdx = Math.min(ws.tokEnd, frames.length)
          const start = Number((chunkOffsetSec + tokenStarts[sIdx]).toFixed(3))
          const end = Number((chunkOffsetSec + Math.max(tokenStarts[eIdx], tokenStarts[sIdx])).toFixed(3))
          allTimings.push({
            word: ws.word,
            start,
            end,
            charStart: ws.charStart,
            charEnd: ws.charEnd,
          })
        }
      }
    }

    audioChunks.push(chunkAudio)
    totalSamples += chunkAudio.length
  }

  const merged = new Float32Array(totalSamples)
  let writePos = 0
  for (const buf of audioChunks) {
    merged.set(buf, writePos)
    writePos += buf.length
  }

  const synthMs = Math.round(totalPhonemizeMs + totalInferMs)
  const durationSec = totalSamples / SAMPLE_RATE
  const rtf = durationSec > 0 ? synthMs / 1000 / durationSec : 0

  post(
    {
      type: 'synthesized',
      id,
      audio: merged,
      sampleRate: SAMPLE_RATE,
      timings: allTimings,
      synthMs,
      phonemizeMs: Math.round(totalPhonemizeMs),
      durationSec,
      rtf,
      hasDurations,
      outputKeys,
      chunkCount: audioChunks.length,
    },
    [merged.buffer],
  )
}

self.addEventListener('message', (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data
  if (msg.type === 'load') {
    void handleLoad(msg.device, msg.dtype).catch((err: unknown) => {
      post({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      })
    })
  } else if (msg.type === 'synthesize') {
    void handleSynthesize(msg.id, msg.text, msg.voice, msg.speed).catch((err: unknown) => {
      post({
        type: 'error',
        id: msg.id,
        message: err instanceof Error ? err.message : String(err),
      })
    })
  }
})
