export const TTS_URL = 'http://127.0.0.1:8000/tts'

export type FetchLike = typeof fetch

/** POST selection text to the local /tts server; returns raw WAV bytes. Voice omitted → server default. */
export async function synthesizeSelection(
  text: string,
  fetchImpl: FetchLike = fetch,
): Promise<ArrayBuffer> {
  const response = await fetchImpl(TTS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  })
  if (!response.ok) {
    throw new Error(`TTS request failed: ${response.status}`)
  }
  return response.arrayBuffer()
}
