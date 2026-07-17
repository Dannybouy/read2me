export const TTS_URL = 'http://127.0.0.1:8000/tts'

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

/** POST selection text to the local /tts server; returns raw WAV bytes. Voice omitted → server default. */
export async function synthesizeSelection(
  text: string,
  fetchImpl: FetchLike = fetch,
): Promise<ArrayBuffer> {
  let response: Response
  try {
    response = await fetchImpl(TTS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    })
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

  return response.arrayBuffer()
}
