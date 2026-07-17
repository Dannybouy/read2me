import { describe, expect, it, vi } from 'vitest'
import {
  ServerUnreachableError,
  SynthesisFailedError,
  synthesizeSelection,
  TTS_URL,
} from './tts.ts'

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

  it('throws ServerUnreachableError when the local server cannot be reached', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))

    await expect(synthesizeSelection('Hello', fetchImpl)).rejects.toBeInstanceOf(
      ServerUnreachableError,
    )
    await expect(synthesizeSelection('Hello', fetchImpl)).rejects.toThrow(
      'TTS server unreachable',
    )
  })

  it('throws SynthesisFailedError with status and detail for non-OK responses', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 422,
      json: async () => ({ detail: 'text must not be whitespace-only' }),
    })

    await expect(synthesizeSelection('Hello', fetchImpl)).rejects.toBeInstanceOf(
      SynthesisFailedError,
    )
    await expect(synthesizeSelection('Hello', fetchImpl)).rejects.toMatchObject({
      status: 422,
      detail: 'text must not be whitespace-only',
      message: 'Synthesis failed (422): text must not be whitespace-only',
    })
  })

  it('throws SynthesisFailedError with status only when detail is unavailable', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => {
        throw new Error('not json')
      },
    })

    await expect(synthesizeSelection('Hello', fetchImpl)).rejects.toMatchObject({
      status: 500,
      detail: undefined,
      message: 'Synthesis failed (500)',
    })
  })
})
