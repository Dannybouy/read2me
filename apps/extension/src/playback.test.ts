import { describe, expect, it, vi } from 'vitest'
import {
  PlaybackController,
  type AudioBufferSourceLike,
  type AudioContextLike,
  type PlaybackSnapshot,
} from './playback.ts'

function makeFakeAudioEnv() {
  const sources: Array<AudioBufferSourceLike & { triggerEnded(): void; stopped: boolean }> = []
  let state: AudioContextState = 'running'
  let currentTime = 0

  const ctx: AudioContextLike & { setCurrentTime(t: number): void } = {
    get state() {
      return state
    },
    get currentTime() {
      return currentTime
    },
    setCurrentTime(t: number) {
      currentTime = t
    },
    destination: {} as AudioDestinationNode,
    resume: vi.fn(async () => {
      state = 'running'
    }),
    suspend: vi.fn(async () => {
      state = 'suspended'
    }),
    decodeAudioData: vi.fn(async (buf: ArrayBuffer) => {
      // Simulate Chrome detaching the buffer passed to decodeAudioData.
      return { length: buf.byteLength } as unknown as AudioBuffer
    }),
    createBufferSource: vi.fn(() => {
      const source: AudioBufferSourceLike & { triggerEnded(): void; stopped: boolean } = {
        buffer: null,
        onended: null,
        stopped: false,
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(() => {
          source.stopped = true
        }),
        disconnect: vi.fn(),
        triggerEnded() {
          source.onended?.call({} as AudioScheduledSourceNode, new Event('ended'))
        },
      }
      sources.push(source)
      return source
    }),
  }

  return { ctx, sources }
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

describe('PlaybackController', () => {
  it('prefetches upcoming chunks while playing and auto-advances across items', async () => {
    const { ctx, sources } = makeFakeAudioEnv()
    const synthesized: string[] = []
    const synthesize = vi.fn(async (text: string) => {
      synthesized.push(text)
      return new Uint8Array([1, 2, 3, 4]).buffer
    })

    const controller = new PlaybackController({
      synthesize,
      createAudioContext: () => ctx,
      prefetchAhead: 2,
      chunkOptions: { intraBlockPauseMs: 0, paragraphPauseMs: 0 },
    })

    await controller.start(
      [
        { id: 'b0', text: 'First block text.' },
        { id: 'b1', text: 'Second block text.' },
        { id: 'b2', text: 'Third block text.' },
      ],
      0,
      'page',
    )
    await flushMicrotasks()

    // Chunk 0 is playing and chunks 1 & 2 have been prefetched in order.
    expect(controller.getSnapshot().status).toBe('playing')
    expect(controller.getSnapshot().activeItemId).toBe('b0')
    expect(synthesized).toEqual(['First block text.', 'Second block text.', 'Third block text.'])
    expect(sources).toHaveLength(1)

    // Finish chunk 0 → advances immediately to b1 from cache without re-fetching.
    sources[0]!.triggerEnded()
    await flushMicrotasks()
    expect(controller.getSnapshot().activeItemId).toBe('b1')
    expect(sources).toHaveLength(2)
    expect(synthesize).toHaveBeenCalledTimes(3)

    // Finish chunk 1 → advances to b2.
    sources[1]!.triggerEnded()
    await flushMicrotasks()
    expect(controller.getSnapshot().activeItemId).toBe('b2')

    // Finish chunk 2 → returns cleanly to idle.
    sources[2]!.triggerEnded()
    await flushMicrotasks()
    expect(controller.getSnapshot().status).toBe('idle')
    expect(controller.getSnapshot().activeItemId).toBeNull()
  })

  it('cancels previous playback cleanly when starting a new selection or jumping', async () => {
    const { ctx, sources } = makeFakeAudioEnv()
    let resolveFirst!: (buf: ArrayBuffer) => void
    const firstPromise = new Promise<ArrayBuffer>((resolve) => {
      resolveFirst = resolve
    })

    const synthesize = vi
      .fn<(text: string) => Promise<ArrayBuffer>>()
      .mockImplementationOnce(() => firstPromise)
      .mockImplementation(async () => new Uint8Array([5, 6]).buffer)

    const controller = new PlaybackController({
      synthesize,
      createAudioContext: () => ctx,
      prefetchAhead: 0,
    })

    const p1 = controller.start([{ id: 'old', text: 'Old selection.' }], 0, 'selection')
    const p2 = controller.start([{ id: 'new', text: 'New selection.' }], 0, 'selection')

    await p2
    // Resolve stale first request after new session started — must be ignored.
    resolveFirst(new Uint8Array([9, 9]).buffer)
    await p1
    await flushMicrotasks()

    expect(controller.getSnapshot().activeItemId).toBe('new')
    expect(controller.getSnapshot().status).toBe('playing')
    expect(sources).toHaveLength(1)
  })

  it('supports pause, resume, nextItem, prevItem, and stop', async () => {
    const { ctx, sources } = makeFakeAudioEnv()
    const synthesize = vi.fn(async () => new Uint8Array([1, 2, 3]).buffer)

    const controller = new PlaybackController({
      synthesize,
      createAudioContext: () => ctx,
      prefetchAhead: 0,
      chunkOptions: { intraBlockPauseMs: 0, paragraphPauseMs: 0 },
    })

    await controller.start(
      [
        { id: 'b0', text: 'Block zero.' },
        { id: 'b1', text: 'Block one.' },
      ],
      0,
      'page',
    )

    await controller.pause()
    expect(controller.getSnapshot().status).toBe('paused')
    expect(ctx.suspend).toHaveBeenCalledTimes(1)

    await controller.resume()
    expect(controller.getSnapshot().status).toBe('playing')
    expect(ctx.resume).toHaveBeenCalledTimes(1)

    await controller.nextItem()
    expect(controller.getSnapshot().activeItemId).toBe('b1')
    expect(sources[0]!.stopped).toBe(true)

    await controller.prevItem()
    expect(controller.getSnapshot().activeItemId).toBe('b0')
    // Replaying b0 should hit cache instead of synthesizing again.
    expect(synthesize).toHaveBeenCalledTimes(2)

    controller.stop()
    expect(controller.getSnapshot().status).toBe('idle')
  })

  it('emits an error snapshot when synthesis fails', async () => {
    const { ctx } = makeFakeAudioEnv()
    const snapshots: PlaybackSnapshot[] = []
    const controller = new PlaybackController({
      synthesize: vi.fn(async () => {
        throw new Error('TTS server unreachable')
      }),
      createAudioContext: () => ctx,
    })

    controller.subscribe((snap) => snapshots.push(snap))
    await controller.start([{ id: 's', text: 'Hello world.' }], 0, 'selection')

    const last = snapshots[snapshots.length - 1]!
    expect(last.status).toBe('error')
    expect(last.errorMessage).toBe('TTS server unreachable')
  })

  it('syncs active words against AudioContext.currentTime and invokes onWordChange', async () => {
    const { ctx } = makeFakeAudioEnv()
    const frameQueue: Array<() => void> = []
    const spokenWords: Array<{ word: string; isNewItem: boolean; charStart: number; charEnd: number }> = []

    const controller = new PlaybackController({
      synthesize: vi.fn(async () => ({
        audio: new Uint8Array([1, 2, 3]).buffer,
        timings: [
          { word: 'Hello', start: 0.1, end: 0.4, charStart: 0, charEnd: 5 },
          { word: 'world', start: 0.45, end: 0.8, charStart: 6, charEnd: 11 },
        ],
      })),
      createAudioContext: () => ctx,
      prefetchAhead: 0,
      requestFrame: (fn) => {
        frameQueue.push(fn)
        return frameQueue.length
      },
      cancelFrame: () => {},
      onWordChange: (w, isNewItem) => {
        spokenWords.push({
          word: w.word,
          isNewItem,
          charStart: w.charStart,
          charEnd: w.charEnd,
        })
      },
    })

    ctx.setCurrentTime(10.0)
    await controller.start([{ id: 'b0', text: 'Hello world.' }], 0, 'page')

    // At t=10.0 (elapsed 0.0), before first word at 0.1s.
    expect(spokenWords).toEqual([])

    // Advance to elapsed 0.2s → 'Hello'.
    ctx.setCurrentTime(10.2)
    frameQueue.shift()?.()
    expect(spokenWords).toEqual([{ word: 'Hello', isNewItem: true, charStart: 0, charEnd: 5 }])
    expect(controller.getSnapshot().activeWord?.word).toBe('Hello')

    // Advance to elapsed 0.6s → 'world'.
    ctx.setCurrentTime(10.6)
    frameQueue.shift()?.()
    expect(spokenWords).toEqual([
      { word: 'Hello', isNewItem: true, charStart: 0, charEnd: 5 },
      { word: 'world', isNewItem: false, charStart: 6, charEnd: 11 },
    ])
    expect(controller.getSnapshot().activeWord?.word).toBe('world')
  })
})
