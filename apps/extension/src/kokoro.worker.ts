import { AutoTokenizer, env, StyleTextToSpeech2Model, Tensor } from '@huggingface/transformers'
import { phonemize } from 'phonemizer'
import { encodeWav, wordTimings, type WordTokenSpan } from './kokoro-audio.ts'
import { synthesizeError, synthesizeResult, type SynthesizeRequest, type WordTiming } from './messages.ts'
import { DEFAULT_SETTINGS, DEFAULT_VOICES } from './settings.ts'

const MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX-timestamped'
const VOICE_BASE_URL = `https://huggingface.co/${MODEL_ID}/resolve/main/voices`
const STYLE_DIM = 256
const MAX_CONTENT_TOKENS = 508
class LoadError extends Error {}

const voiceCache = new Map<string, Float32Array>()
type Tokenizer = Awaited<ReturnType<typeof AutoTokenizer.from_pretrained>>

function progress(status: string) {
  self.postMessage({ type: 'progress', status })
}

const PUNCT_CHARS = ';:,.!?¡¿—…"«»“”(){}[]'
const PUNCT_SPLIT_RE = new RegExp(
  `(\\s*[${PUNCT_CHARS.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}]+\\s*)+`,
  'g',
)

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

type Input = { tokenIds: number[]; wordSpans: WordTokenSpan[] }

// The player already chunks by sentence. Numbers and abbreviations can still
// expand beyond Kokoro's token budget. Split before a word instead of clipping.
async function prepare(text: string, tok: Tokenizer, lang: 'a' | 'b'): Promise<Input[]> {
  const inputs: Input[] = []
  let tokenIds = [0]
  let wordSpans: WordTokenSpan[] = []
  function flush() {
    if (tokenIds.length > 1) inputs.push({ tokenIds: [...tokenIds, 0], wordSpans })
    tokenIds = [0]
    wordSpans = []
  }
  function append(fragment: string, source?: Omit<WordTokenSpan, 'tokStart' | 'tokEnd'>) {
    if (!fragment) return
    const encoded = tok(fragment, { add_special_tokens: false })
    const ids = encoded.input_ids.data as BigInt64Array
    if (tokenIds.length - 1 + ids.length > MAX_CONTENT_TOKENS) flush()
    for (let i = 0; i < ids.length; i += MAX_CONTENT_TOKENS) {
      if (i) flush()
      const tokStart = tokenIds.length
      for (const id of ids.subarray(i, i + MAX_CONTENT_TOKENS)) tokenIds.push(Number(id))
      if (source) wordSpans.push({ ...source, tokStart, tokEnd: tokenIds.length })
    }
  }

  const ipa = async (raw: string) => cleanPhonemes(
    (await phonemize(normalizeForPhonemizer(raw), lang === 'a' ? 'en-us' : 'en')).join(' '), lang,
  )
  async function clause(raw: string, offset: number) {
    const words = [...raw.matchAll(/\S+/g)]
    if (!words.length) return
    const phones = (await ipa(raw)).split(/\s+/)
    for (const [i, match] of words.entries()) {
      const word = normalizeWord(match[0]) || match[0]
      const charStart = offset + match.index + Math.max(0, match[0].search(/[A-Za-z0-9]/))
      // Keep connected speech when possible. Fall back to individual words
      // when eSpeak expands a source word into several spoken words.
      const fragment = phones.length === words.length ? phones[i] : await ipa(match[0])
      if (i) append(' ')
      append(fragment, { word, charStart, charEnd: charStart + word.length })
    }
  }

  let cursor = 0
  for (const match of text.matchAll(PUNCT_SPLIT_RE)) {
    await clause(text.slice(cursor, match.index), cursor)
    append(match[0].replace(/\(/g, '«').replace(/\)/g, '»'))
    cursor = match.index + match[0].length
  }
  await clause(text.slice(cursor), cursor)
  flush()
  return inputs
}

type Engine = { model: StyleTextToSpeech2Model; tokenizer: Tokenizer }
let engine: Engine | undefined

async function infer(model: Engine['model'], tokenIds: number[], voice: Float32Array, speed: number) {
  const offset = (tokenIds.length - 2) * STYLE_DIM
  const out = await model({
    input_ids: new Tensor('int64', BigInt64Array.from(tokenIds, BigInt), [1, tokenIds.length]),
    style: new Tensor('float32', voice.slice(offset, offset + STYLE_DIM), [1, STYLE_DIM]),
    speed: new Tensor('float32', new Float32Array([speed]), [1]),
  }) as Record<string, Tensor>
  return {
    samples: out.waveform.data as Float32Array,
    durations: (out.durations ?? out.pred_dur).data as ArrayLike<number | bigint>,
  }
}

async function load(voice: Float32Array): Promise<Engine> {
  const adapter = await navigator.gpu?.requestAdapter().catch(() => null)
  const runtime = adapter
    ? { device: 'webgpu', dtype: 'fp32' } as const
    : { device: 'wasm', dtype: 'q8' } as const
  progress(`Loading Kokoro · ${adapter ? 'WebGPU · 326 MB' : 'WASM · 92 MB'}`)
  let lastMB = 0
  const [model, tokenizer] = await Promise.all([
    StyleTextToSpeech2Model.from_pretrained(MODEL_ID, {
      ...runtime,
      progress_callback(info) {
        if (info.status !== 'progress' || !info.file.endsWith('.onnx')) return
        const mb = Math.round(info.loaded / 1e6)
        if (mb <= lastMB) return
        lastMB = mb
        const total = info.total ? ` / ${Math.round(info.total / 1e6)}` : ''
        progress(`Loading Kokoro · ${mb}${total} MB`)
      },
    }),
    AutoTokenizer.from_pretrained(MODEL_ID),
  ])
  if (adapter) {
    progress('Warming up WebGPU…')
    const [warmup] = await prepare('hi', tokenizer, 'a')
    await infer(model, warmup.tokenIds, voice, 1)
  }
  return { model, tokenizer }
}

async function synthesize({ text, voice = DEFAULT_SETTINGS.voice, speed = 1 }: SynthesizeRequest) {
  if (!DEFAULT_VOICES.some(v => v.id === voice)) throw new Error('Unknown built-in voice')
  if (!voiceCache.has(voice)) progress('Loading voice…')
  const style = await loadVoice(voice).catch(cause => {
    throw new LoadError('Could not load the voice. Check your connection and retry.', { cause })
  })
  engine ??= await load(style).catch(cause => {
    throw new LoadError('Could not load Kokoro. Check your connection or switch engines.', { cause })
  })
  progress('')
  const inputs = await prepare(text, engine.tokenizer, voice.startsWith('b') ? 'b' : 'a')
  if (!inputs.length) throw new Error('No speakable text')
  const timings: WordTiming[] = []
  const audio: Float32Array[] = []
  let length = 0
  for (const { tokenIds, wordSpans } of inputs) {
    const { samples, durations } = await infer(engine.model, tokenIds, style, speed)
    timings.push(...wordTimings(wordSpans, durations, samples.length, length))
    audio.push(samples)
    length += samples.length
  }
  if (audio.length === 1) return synthesizeResult(encodeWav(audio[0]), timings)
  const merged = new Float32Array(length)
  let offset = 0
  for (const samples of audio) {
    merged.set(samples, offset)
    offset += samples.length
  }
  return synthesizeResult(encodeWav(merged), timings)
}

self.onmessage = async ({ data }: MessageEvent<{ request: SynthesizeRequest; wasmPaths: string }>) => {
  try {
    env.allowLocalModels = false
    env.backends.onnx.wasm!.wasmPaths = data.wasmPaths
    env.backends.onnx.wasm!.numThreads = 1
    const result = await synthesize(data.request)
    self.postMessage(result, { transfer: [result.audio] })
  } catch (error) {
    console.error('Kokoro synthesis failed', error)
    const message = error instanceof LoadError
      ? error.message : 'Browser speech failed. Retry or switch engines.'
    self.postMessage(synthesizeError('synthesis-failed', message))
  }
}
