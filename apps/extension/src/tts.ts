import { isVoiceList, type SynthesisOptions, type WordTiming } from './messages.ts'

export const VOICES_URL = 'http://127.0.0.1:8000/voices'
export const TTS_URL = 'http://127.0.0.1:8000/tts'
// TEMPORARY DEBUG TRANSCRIPT (safe to delete later)
export const DEBUG_WORD_URL = 'http://127.0.0.1:8000/debug/word'

export type SynthesizedAudio = {
  audio: ArrayBuffer
  timings: WordTiming[]
}

export type FetchLike = typeof fetch

export class ServerUnreachableError extends Error {
  readonly kind = 'server-unreachable' as const

  constructor() {
    super('TTS server unreachable')
    this.name = 'ServerUnreachableError'
  }
}

export class SynthesisFailedError extends Error {
  readonly kind = 'synthesis-failed' as const
  readonly status: number
  readonly detail: string | undefined

  constructor(status: number, detail?: string) {
    super(detail ? `Synthesis failed (${status}): ${detail}` : `Synthesis failed (${status})`)
    this.name = 'SynthesisFailedError'
    this.status = status
    this.detail = detail
  }
}

function detailFromBody(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null || !('detail' in body)) return undefined
  const detail = body.detail
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) {
    return detail
      .map((item) => {
        if (typeof item === 'object' && item !== null && 'msg' in item) {
          return String(item.msg)
        }
        return JSON.stringify(item)
      })
      .join('; ')
  }
  return undefined
}

function parseTimingsHeader(raw: string | null): WordTiming[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const timings: WordTiming[] = []
    for (const item of parsed) {
      if (typeof item !== 'object' || item === null) continue
      const rec = item as Record<string, unknown>
      if (
        typeof rec.w === 'string' &&
        typeof rec.s === 'number' &&
        typeof rec.e === 'number' &&
        typeof rec.cs === 'number' &&
        typeof rec.ce === 'number'
      ) {
        timings.push({
          word: rec.w,
          start: rec.s,
          end: rec.e,
          charStart: rec.cs,
          charEnd: rec.ce,
        })
      }
    }
    return timings
  } catch {
    return []
  }
}

async function request(fetchImpl: FetchLike, url: string, init: RequestInit): Promise<Response> {
  let response: Response
  try {
    response = await fetchImpl(url, init)
  } catch {
    throw new ServerUnreachableError()
  }

  if (!response.ok) {
    let detail: string | undefined
    try {
      detail = detailFromBody(await response.json())
    } catch {
      detail = undefined
    }
    throw new SynthesisFailedError(response.status, detail)
  }

  return response
}

export async function fetchVoices(fetchImpl: FetchLike = fetch) {
  const response = await request(fetchImpl, VOICES_URL, { method: 'GET' })
  const body = await response.json()
  if (typeof body?.default !== 'string' || !isVoiceList(body.voices)) {
    throw new SynthesisFailedError(response.status, 'Invalid voice catalog')
  }
  return { defaultVoice: body.default as string, voices: body.voices }
}

export async function synthesizeSelectionWithTimings(
  text: string,
  optionsOrFetch: SynthesisOptions | FetchLike = {},
  fetchImpl: FetchLike = fetch,
): Promise<SynthesizedAudio> {
  const options = typeof optionsOrFetch === 'function' ? {} : optionsOrFetch
  if (typeof optionsOrFetch === 'function') fetchImpl = optionsOrFetch
  const response = await request(fetchImpl, TTS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, ...options }),
  })
  const timings = parseTimingsHeader(response.headers?.get?.('X-Read2Me-Timings') ?? null)
  const audio = await response.arrayBuffer()
  return { audio, timings }
}

/** POST selection text to the local /tts server; returns raw WAV bytes. Voice omitted → server default. */
export async function synthesizeSelection(
  text: string,
  fetchImpl: FetchLike = fetch,
): Promise<ArrayBuffer> {
  const { audio } = await synthesizeSelectionWithTimings(text, fetchImpl)
  return audio
}

// TEMPORARY DEBUG TRANSCRIPT (safe to delete later)
export async function sendDebugWord(
  payload: { word: string; newBlock?: boolean; done?: boolean },
  fetchImpl: FetchLike = fetch,
): Promise<void> {
  try {
    await fetchImpl(DEBUG_WORD_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        word: payload.word,
        new_block: Boolean(payload.newBlock),
        done: Boolean(payload.done),
      }),
    })
  } catch {
    // Non-critical temporary debug logging; ignore network failures.
  }
}
