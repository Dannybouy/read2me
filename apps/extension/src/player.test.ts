import { describe, expect, it, vi } from 'vitest'
import { playAudioBuffer } from './player.ts'

describe('playAudioBuffer', () => {
  it('decodes raw bytes and starts playback through Web Audio', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]).buffer
    const decoded = { duration: 0.1 } as AudioBuffer
    const source = {
      connect: vi.fn(),
      start: vi.fn(),
    }
    const audioContext = {
      decodeAudioData: vi.fn().mockResolvedValue(decoded),
      destination: {} as AudioDestinationNode,
      createBufferSource: vi.fn().mockReturnValue(source),
    }

    await playAudioBuffer(bytes, audioContext as unknown as AudioContext)

    expect(audioContext.decodeAudioData).toHaveBeenCalledWith(bytes)
    expect(audioContext.createBufferSource).toHaveBeenCalledOnce()
    expect(source.connect).toHaveBeenCalledWith(audioContext.destination)
    expect(source.start).toHaveBeenCalledOnce()
  })
})
