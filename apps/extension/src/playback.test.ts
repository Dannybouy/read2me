import { describe, expect, it, vi } from 'vitest'
import {
  PlaybackController,
  VoicePreview,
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
      return { duration: buf.byteLength, length: buf.byteLength } as unknown as AudioBuffer
    }),
    createBufferSource: vi.fn(() => {
      const source: AudioBufferSourceLike & { triggerEnded(): void; stopped: boolean } = {
        buffer: null,
        playbackRate: { value: 1 },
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

describe('playback clock and seeking', () => {
  const items = [
    { id: 'a', text: 'First block' },
    { id: 'b', text: 'Second block with eight words for three seconds' },
    { id: 'c', text: 'Third block' },
  ]

  function setup(speedTransitionDebounceMs = 0) {
    const { ctx, sources } = makeFakeAudioEnv()
    let frame = () => {}
    const synthesize = vi.fn(async (_text: string, options: { speed: number; voice: string }) => {
      const duration = Math.round(12 / options.speed)
      return {
        audio: new ArrayBuffer(duration),
        timings: Array.from({ length: 12 }, (_, i) => ({
          word: String(i),
          start: (i / 12) * duration,
          end: ((i + 0.8) / 12) * duration,
          charStart: i,
          charEnd: i + 1,
        })),
      }
    })
    const controller = new PlaybackController({
      synthesize,
      createAudioContext: () => ctx,
      requestFrame: fn => { frame = fn; return 1 },
      cancelFrame: () => {},
      prefetchAhead: 1,
      speedTransitionDebounceMs,
      chunkOptions: { paragraphPauseMs: 0 },
    })
    return { ctx, sources, synthesize, controller, tick: () => frame() }
  }

  it('transitions speed cleanly at native Kokoro speed without pitch-shifting playbackRate', async () => {
    const { controller, ctx, sources, tick, synthesize } = setup(0)
    await controller.start(items)
    expect(sources[0]?.playbackRate?.value).toBe(1)

    // Advance to word 1 (at t=1.7s, near end of word 1 at 1.8s) and change speed 1.0x -> 2.0x.
    ctx.setCurrentTime(1.8)
    tick()
    expect(controller.getSnapshot().activeWord?.word).toBe('1')
    controller.setSpeed(2)

    // Never pitch-shift the currently playing Web Audio source!
    expect(sources[0]?.playbackRate?.value).toBe(1)

    // Wait for background Kokoro re-synthesis and handoff at next word boundary (word 2 -> start=1s in 6s 2.0x buffer).
    await flushMicrotasks()
    expect(sources).toHaveLength(2)
    expect(sources[0]?.stopped).toBe(true)
    expect(sources[1]?.playbackRate?.value).toBe(1)
    expect(sources[1]?.start).toHaveBeenCalledWith(0, 1)
    expect(synthesize).toHaveBeenCalledWith(items[0]!.text, { speed: 2, voice: 'af_heart', engineMode: 'browser' })
    expect(synthesize).toHaveBeenCalledWith(items[1]!.text, { speed: 2, voice: 'af_heart', engineMode: 'browser' })

    // Pause on word 2, drop speed 2.0x -> 1.0x while paused, then resume at natural 1.0x pitch from word 2.
    await controller.pause()
    ctx.setCurrentTime(50)
    controller.setSpeed(1)
    expect(sources[1]?.playbackRate?.value).toBe(1)
    await controller.resume()
    await flushMicrotasks()
    expect(sources[2]?.playbackRate?.value).toBe(1)
    expect(sources[2]?.start).toHaveBeenCalledWith(0, 2)

    controller.stop()
    expect(controller.getSnapshot().speed).toBe(1)
  })

  it('seeks in real seconds, snaps to the closest word and preserves suspension', async () => {
    const { controller, ctx, sources } = setup(0)
    await controller.start(items.slice(0, 1))
    ctx.setCurrentTime(0.7)
    await controller.pause()
    await controller.seekBy(4)
    expect(sources[0]?.stopped).toBe(true)
    expect(sources[1]?.start).toHaveBeenCalledWith(0, 5)
    expect(sources[1]?.playbackRate?.value).toBe(1)
    expect(ctx.decodeAudioData).toHaveBeenCalledOnce()
    expect(controller.getSnapshot()).toMatchObject({
      status: 'paused', activeWord: { word: '5' }, totalSeconds: 12, remainingSeconds: 7,
    })
    expect(ctx.resume).not.toHaveBeenCalled()
    await controller.resume()
    await controller.seekBy(-10)
    expect(sources[2]?.start).toHaveBeenCalledWith(0, 0)
    await controller.seekBy(30)
    expect(sources[3]?.start).toHaveBeenCalledWith(0, 11)
  })

  it('walks estimated then known durations in both directions across blocks', async () => {
    const { controller, ctx, sources } = setup()
    await controller.start(items)
    expect(controller.getSnapshot().totalSeconds).toBe(15.75)
    ctx.setCurrentTime(6)
    await controller.seekBy(10)
    expect(controller.getSnapshot().itemIndex).toBe(2)
    expect(sources[1]?.start).toHaveBeenCalledWith(0, 1)
    await controller.pause()
    await controller.seekBy(-10)
    expect(controller.getSnapshot()).toMatchObject({ itemIndex: 0, status: 'paused' })
    expect(sources[2]?.start).toHaveBeenCalledWith(0, 6)
    await controller.jumpToItem(1)
    await controller.jumpToItem(0)
    ctx.setCurrentTime(12)
    await controller.seekBy(10)
    expect(controller.getSnapshot()).toMatchObject({ itemIndex: 1, totalSeconds: 36, remainingSeconds: 20 })
    expect(sources.at(-1)?.start).toHaveBeenCalledWith(0, 4)
    await controller.seekBy(-10)
    expect(sources.at(-1)?.start).toHaveBeenCalledWith(0, 6)
  })

  it('ignores stale audio on a seek while loading', async () => {
    const { controller, sources } = setup()
    const pending = controller.start(items)
    await controller.seekBy(10)
    await pending
    expect(controller.getSnapshot().itemIndex).toBe(2)
    expect(sources).toHaveLength(1)
  })

  it('partitions the cache by voice and clamped speed', async () => {
    const { controller, synthesize } = setup()
    for (const [voice, speed] of [['af_heart', 1], ['af_bella', 1], ['af_bella', 4], ['af_heart', 1]] as const) {
      controller.setVoice(voice)
      controller.setSpeed(speed)
      await controller.start(items.slice(0, 1))
      controller.stop()
    }
    expect(synthesize).toHaveBeenCalledTimes(3)
    expect(synthesize).toHaveBeenLastCalledWith(items[0]!.text, { voice: 'af_bella', speed: 2.5, engineMode: 'browser' })
  })

  it('keeps the selected engine on stop and separates cached audio by engine', async () => {
    const { controller, synthesize } = setup()
    for (const mode of ['browser', 'server', 'browser'] as const) {
      controller.setEngineMode(mode)
      await controller.start(items.slice(0, 1))
      controller.stop()
      expect(controller.getSnapshot().engineMode).toBe(mode)
    }
    expect(synthesize).toHaveBeenCalledTimes(2)
    expect(synthesize).toHaveBeenLastCalledWith(items[0].text, expect.objectContaining({ engineMode: 'server' }))
  })

  it.each(['server-unreachable', 'synthesis-failed'])('retains %s for retry', async kind => {
    const { controller, synthesize } = setup()
    synthesize.mockRejectedValueOnce(Object.assign(new Error('failed'), { kind }))
    await controller.start(items, 1)
    expect(controller.getSnapshot().errorKind).toBe(kind)
    await controller.retry()
    expect(controller.getSnapshot()).toMatchObject({ status: 'playing', itemIndex: 1, errorKind: null })
  })

  it('auditions one sample at a time, reusing WAV bytes per voice', async () => {
    const { ctx, sources, synthesize } = setup()
    const preview = new VoicePreview(synthesize, () => ctx)
    const ended = vi.fn()
    await preview.play('af_heart', ended)
    await preview.play('af_bella', ended)
    expect(sources[0]?.stopped).toBe(true)
    await preview.play('af_heart', ended)
    expect(synthesize).toHaveBeenCalledTimes(2)
    await preview.play('af_heart', ended, 'server')
    expect(synthesize).toHaveBeenCalledTimes(3)
    sources.at(-1)?.triggerEnded()
    expect(ended).toHaveBeenCalledOnce()
  })
})
