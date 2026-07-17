import { describe, expect, it, vi } from 'vitest'
import { synthesizeSelection, TTS_URL } from './tts.ts'

describe('synthesizeSelection', () => {
  it('POSTs text to local /tts without voice and returns audio bytes', async () => {
    const audio = new Uint8Array([0x52, 0x49, 0x46, 0x46]).buffer
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => audio,
    })

    const result = await synthesizeSelection('Hello from Read2Me', fetchImpl)

    expect(fetchImpl).toHaveBeenCalledOnce()
    expect(fetchImpl).toHaveBeenCalledWith(TTS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Hello from Read2Me' }),
    })
    expect(result).toBe(audio)
  })
})
