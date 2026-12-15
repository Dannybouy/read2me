import { chunkText, type ChunkOptions } from './chunker.ts'
import type { WordTiming } from './messages.ts'

export type PlayableItem = {
  id: string
  text: string
}

export type ActiveWord = {
  word: string
  itemIndex: number
  itemId: string
  charStart: number
  charEnd: number
  wordIndex: number
}

export type PlaybackStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error'
export type PlaybackMode = 'none' | 'page' | 'selection'

export type PlaybackSnapshot = {
  status: PlaybackStatus
  mode: PlaybackMode
  itemIndex: number
  itemCount: number
  chunkIndex: number
  chunkCount: number
  activeItemId: string | null
  activeWord: ActiveWord | null
  errorMessage: string | null
}

export type SynthesizedChunk = {
  audio: ArrayBuffer
  timings: WordTiming[]
}

export type SynthesizeOutput = ArrayBuffer | { audio: ArrayBuffer; timings?: WordTiming[] }
export type SynthesizeFn = (text: string) => Promise<SynthesizeOutput>
export type PlaybackListener = (snapshot: PlaybackSnapshot) => void
export type WordChangeListener = (word: ActiveWord, isNewItem: boolean) => void

export type AudioBufferSourceLike = {
  buffer: AudioBuffer | null
  onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null
  connect(destination: AudioDestinationNode): void
  start(): void
  stop(): void
  disconnect?(): void
}

export type AudioContextLike = {
  readonly state: AudioContextState
  readonly currentTime?: number
  readonly destination: AudioDestinationNode
  resume(): Promise<void>
  suspend(): Promise<void>
  decodeAudioData(audioData: ArrayBuffer): Promise<AudioBuffer>
  createBufferSource(): AudioBufferSourceLike
}

export type PlaybackControllerOptions = {
  synthesize: SynthesizeFn
  createAudioContext?: () => AudioContextLike
  prefetchAhead?: number
  maxCacheEntries?: number
  chunkOptions?: ChunkOptions
  onWordChange?: WordChangeListener
  onSessionFinish?: () => void
  /** Allow overriding timer scheduling in tests. */
  scheduleTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void
  /** Allow overriding frame polling in tests. */
  requestFrame?: (fn: () => void) => number
  cancelFrame?: (id: number) => void
}

type QueueEntry = {
  itemIndex: number
  itemId: string
  chunkIndex: number
  chunkCount: number
  text: string
  startOffset: number
  pauseAfterMs: number
}

const DEFAULT_PREFETCH_AHEAD = 2
const DEFAULT_MAX_CACHE_ENTRIES = 40

const INITIAL_SNAPSHOT: PlaybackSnapshot = {
  status: 'idle',
  mode: 'none',
  itemIndex: -1,
  itemCount: 0,
  chunkIndex: 0,
  chunkCount: 0,
  activeItemId: null,
  activeWord: null,
  errorMessage: null,
}

function normalizeSynthOutput(output: SynthesizeOutput): SynthesizedChunk {
  if (output instanceof ArrayBuffer) {
    return { audio: output, timings: [] }
  }
  return {
    audio: output.audio,
    timings: output.timings ?? [],
  }
}

/** Find the index of the active word at `elapsedSec` within sorted `timings`. */
export function findActiveWordIndex(timings: WordTiming[], elapsedSec: number): number {
  if (timings.length === 0) return -1
  let active = -1
  for (let i = 0; i < timings.length; i++) {
    const t = timings[i]!
    if (elapsedSec + 0.015 >= t.start) {
      active = i
    } else {
      break
    }
  }
  return active
}

/**
 * Reusable chunked audio queue & playback controller.
 * Keeps a single AudioContext, prefetches upcoming chunks ahead of playback,
 * syncs word-level highlights against AudioContext.currentTime,
 * supports instant cancellation/jumping/pause/resume, and caches recent audio.
 */
export class PlaybackController {
  private readonly synthesize: SynthesizeFn
  private readonly createAudioContext: () => AudioContextLike
  private readonly prefetchAhead: number
  private readonly maxCacheEntries: number
  private readonly chunkOptions: ChunkOptions | undefined
  private readonly onWordChange: WordChangeListener | undefined
  private readonly onSessionFinish: (() => void) | undefined
  private readonly scheduleTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  private readonly clearTimer: (id: ReturnType<typeof setTimeout>) => void
  private readonly requestFrame: (fn: () => void) => number
  private readonly cancelFrame: (id: number) => void

  private audioContext: AudioContextLike | null = null
  private activeSource: AudioBufferSourceLike | null = null
  private pauseTimer: ReturnType<typeof setTimeout> | null = null
  private waitingToAdvanceAfterResume = false

  // Word-sync loop state for the currently playing chunk.
  private wordFrameId: number | null = null
  private activeChunkStartTime = 0
  private activeChunkTimings: WordTiming[] = []
  private activeChunkEntry: QueueEntry | null = null
  private activeWordTimingIndex = -1
  private lastAnnouncedItemIndex = -1

  private sessionId = 0
  private mode: PlaybackMode = 'none'
  private itemCount = 0
  private queue: QueueEntry[] = []
  private itemFirstQueueIndex = new Map<number, number>()
  private cursor = 0

  /** In-flight synthesis promises for the current session, keyed by queue index. */
  private inflight = new Map<number, Promise<SynthesizedChunk>>()
  /** Simple LRU cache of synthesized WAV bytes + timings keyed by exact chunk text. */
  private audioCache = new Map<string, SynthesizedChunk>()

  private snapshot: PlaybackSnapshot = { ...INITIAL_SNAPSHOT }
  private listeners = new Set<PlaybackListener>()

  constructor(options: PlaybackControllerOptions) {
    this.synthesize = options.synthesize
    this.createAudioContext = options.createAudioContext ?? (() => new AudioContext())
    this.prefetchAhead = Math.max(0, options.prefetchAhead ?? DEFAULT_PREFETCH_AHEAD)
    this.maxCacheEntries = Math.max(0, options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES)
    this.chunkOptions = options.chunkOptions
    this.onWordChange = options.onWordChange
    this.onSessionFinish = options.onSessionFinish
    this.scheduleTimer = options.scheduleTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimer = options.clearTimer ?? ((id) => clearTimeout(id))
    this.requestFrame =
      options.requestFrame ??
      ((fn) =>
        typeof requestAnimationFrame === 'function'
          ? requestAnimationFrame(fn)
          : (setTimeout(fn, 16) as unknown as number))
    this.cancelFrame =
      options.cancelFrame ??
      ((id) => {
        if (typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(id)
        } else {
          clearTimeout(id)
        }
      })
  }

  getSnapshot(): PlaybackSnapshot {
    return { ...this.snapshot }
  }

  subscribe(listener: PlaybackListener): () => void {
    this.listeners.add(listener)
    listener(this.getSnapshot())
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Start reading an ordered list of items from `startItemIndex` onward. */
  async start(
    items: PlayableItem[],
    startItemIndex = 0,
    mode: Exclude<PlaybackMode, 'none'> = 'page',
  ): Promise<void> {
    this.cancelActiveSession()

    const queue: QueueEntry[] = []
    const itemFirstQueueIndex = new Map<number, number>()

    items.forEach((item, itemIndex) => {
      const chunks = chunkText(item.text, this.chunkOptions)
      if (chunks.length === 0) return
      itemFirstQueueIndex.set(itemIndex, queue.length)
      chunks.forEach((chunk, chunkIndex) => {
        queue.push({
          itemIndex,
          itemId: item.id,
          chunkIndex,
          chunkCount: chunks.length,
          text: chunk.text,
          startOffset: chunk.startOffset,
          pauseAfterMs: chunk.pauseAfterMs,
        })
      })
    })

    if (queue.length === 0) {
      this.resetToIdle()
      return
    }

    const clampedStart = Math.max(0, Math.min(startItemIndex, items.length - 1))
    let startQueueIndex = itemFirstQueueIndex.get(clampedStart)
    if (startQueueIndex === undefined) {
      for (let i = clampedStart; i < items.length; i++) {
        const idx = itemFirstQueueIndex.get(i)
        if (idx !== undefined) {
          startQueueIndex = idx
          break
        }
      }
    }
    if (startQueueIndex === undefined) {
      this.resetToIdle()
      return
    }

    this.mode = mode
    this.itemCount = items.length
    this.queue = queue
    this.itemFirstQueueIndex = itemFirstQueueIndex
    this.cursor = startQueueIndex
    this.lastAnnouncedItemIndex = -1

    const session = this.sessionId
    await this.playCurrent(session)
  }

  /** Jump to another item in the currently loaded queue. */
  async jumpToItem(itemIndex: number): Promise<void> {
    if (this.queue.length === 0) return
    const clamped = Math.max(0, Math.min(itemIndex, this.itemCount - 1))
    const targetQueueIndex = this.itemFirstQueueIndex.get(clamped)
    if (targetQueueIndex === undefined) return

    this.cancelActiveSession()
    this.cursor = targetQueueIndex
    this.lastAnnouncedItemIndex = -1
    const session = this.sessionId
    await this.playCurrent(session)
  }

  async nextItem(): Promise<void> {
    if (this.queue.length === 0) return
    const currentEntry = this.queue[this.cursor]
    if (!currentEntry) return
    for (let i = currentEntry.itemIndex + 1; i < this.itemCount; i++) {
      if (this.itemFirstQueueIndex.has(i)) {
        await this.jumpToItem(i)
        return
      }
    }
  }

  async prevItem(): Promise<void> {
    if (this.queue.length === 0) return
    const currentEntry = this.queue[this.cursor]
    if (!currentEntry) return
    for (let i = currentEntry.itemIndex - 1; i >= 0; i--) {
      if (this.itemFirstQueueIndex.has(i)) {
        await this.jumpToItem(i)
        return
      }
    }
    await this.jumpToItem(currentEntry.itemIndex)
  }

  async pause(): Promise<void> {
    if (this.snapshot.status !== 'playing') return
    this.stopWordLoop()
    if (this.pauseTimer !== null) {
      this.clearTimer(this.pauseTimer)
      this.pauseTimer = null
      this.waitingToAdvanceAfterResume = true
    }
    if (this.audioContext && this.audioContext.state === 'running') {
      await this.audioContext.suspend()
    }
    this.updateSnapshot({ status: 'paused' })
  }

  async resume(): Promise<void> {
    if (this.snapshot.status !== 'paused') return
    if (this.audioContext && this.audioContext.state === 'suspended') {
      await this.audioContext.resume()
    }
    this.updateSnapshot({ status: 'playing' })
    if (this.waitingToAdvanceAfterResume) {
      this.waitingToAdvanceAfterResume = false
      const session = this.sessionId
      this.cursor += 1
      await this.playCurrent(session)
      return
    }
    if (this.activeSource && this.activeChunkTimings.length > 0) {
      this.startWordLoop(this.sessionId)
    }
  }

  async togglePlayPause(): Promise<void> {
    if (this.snapshot.status === 'playing') {
      await this.pause()
    } else if (this.snapshot.status === 'paused') {
      await this.resume()
    }
  }

  stop(): void {
    const wasActive = this.snapshot.status !== 'idle'
    this.cancelActiveSession()
    this.resetToIdle()
    if (wasActive) {
      this.onSessionFinish?.()
    }
  }

  private stopWordLoop(): void {
    if (this.wordFrameId !== null) {
      this.cancelFrame(this.wordFrameId)
      this.wordFrameId = null
    }
  }

  private startWordLoop(session: number): void {
    this.stopWordLoop()
    if (this.activeChunkTimings.length === 0 || !this.activeChunkEntry) return

    const tick = (): void => {
      if (session !== this.sessionId || this.snapshot.status !== 'playing') {
        this.wordFrameId = null
        return
      }

      const ctx = this.audioContext
      const entry = this.activeChunkEntry
      if (!ctx || !entry) {
        this.wordFrameId = null
        return
      }

      const elapsed = (ctx.currentTime ?? 0) - this.activeChunkStartTime
      const idx = findActiveWordIndex(this.activeChunkTimings, elapsed)

      if (idx >= 0 && idx !== this.activeWordTimingIndex) {
        this.activeWordTimingIndex = idx
        const timing = this.activeChunkTimings[idx]!
        const charStart =
          entry.startOffset >= 0 && timing.charStart >= 0
            ? entry.startOffset + timing.charStart
            : -1
        const charEnd =
          charStart >= 0 && timing.charEnd >= 0 ? entry.startOffset + timing.charEnd : -1

        const activeWord: ActiveWord = {
          word: timing.word,
          itemIndex: entry.itemIndex,
          itemId: entry.itemId,
          charStart,
          charEnd,
          wordIndex: idx,
        }
        const isNewItem = this.lastAnnouncedItemIndex !== entry.itemIndex
        this.lastAnnouncedItemIndex = entry.itemIndex

        this.updateSnapshot({ activeWord })
        this.onWordChange?.(activeWord, isNewItem)
      }

      this.wordFrameId = this.requestFrame(tick)
    }

    tick()
  }

  private cancelActiveSession(): void {
    this.sessionId += 1
    this.waitingToAdvanceAfterResume = false
    this.inflight.clear()
    this.stopWordLoop()
    this.activeChunkTimings = []
    this.activeChunkEntry = null
    this.activeWordTimingIndex = -1

    if (this.pauseTimer !== null) {
      this.clearTimer(this.pauseTimer)
      this.pauseTimer = null
    }

    if (this.activeSource) {
      const source = this.activeSource
      this.activeSource = null
      source.onended = null
      try {
        source.stop()
      } catch {
        // Already stopped or ended.
      }
      source.disconnect?.()
    }
  }

  private resetToIdle(): void {
    this.stopWordLoop()
    this.mode = 'none'
    this.itemCount = 0
    this.queue = []
    this.itemFirstQueueIndex.clear()
    this.cursor = 0
    this.lastAnnouncedItemIndex = -1
    this.snapshot = { ...INITIAL_SNAPSHOT }
    this.emit()
  }

  private ensureAudioContext(): AudioContextLike {
    if (!this.audioContext) {
      this.audioContext = this.createAudioContext()
    }
    return this.audioContext
  }

  private fetchChunk(queueIndex: number, session: number): Promise<SynthesizedChunk> {
    const entry = this.queue[queueIndex]
    if (!entry) {
      return Promise.reject(new Error('Chunk out of range'))
    }

    const cached = this.audioCache.get(entry.text)
    if (cached) {
      this.audioCache.delete(entry.text)
      this.audioCache.set(entry.text, cached)
      return Promise.resolve(cached)
    }

    const existing = this.inflight.get(queueIndex)
    if (existing) return existing

    const promise = this.synthesize(entry.text).then((raw) => {
      const synthesized = normalizeSynthOutput(raw)
      if (this.maxCacheEntries > 0) {
        this.audioCache.set(entry.text, synthesized)
        while (this.audioCache.size > this.maxCacheEntries) {
          const oldestKey = this.audioCache.keys().next().value
          if (oldestKey === undefined) break
          this.audioCache.delete(oldestKey)
        }
      }
      if (this.sessionId === session) {
        this.inflight.delete(queueIndex)
      }
      return synthesized
    })

    this.inflight.set(queueIndex, promise)
    promise.catch(() => {
      if (this.sessionId === session) {
        this.inflight.delete(queueIndex)
      }
    })
    return promise
  }

  private prefetchFollowing(fromIndex: number, session: number): void {
    if (this.prefetchAhead <= 0) return

    for (const idx of this.inflight.keys()) {
      if (idx < fromIndex) this.inflight.delete(idx)
    }

    let chain = Promise.resolve()
    for (let offset = 1; offset <= this.prefetchAhead; offset++) {
      const targetIndex = fromIndex + offset
      if (targetIndex >= this.queue.length) break
      chain = chain.then(async () => {
        if (this.sessionId !== session) return
        try {
          await this.fetchChunk(targetIndex, session)
        } catch {
          // Handled if/when playback actually reaches this chunk.
        }
      })
    }
  }

  private async playCurrent(session: number): Promise<void> {
    if (session !== this.sessionId) return

    const entry = this.queue[this.cursor]
    if (!entry) {
      this.resetToIdle()
      this.onSessionFinish?.()
      return
    }

    this.updateSnapshot({
      status: 'loading',
      mode: this.mode,
      itemIndex: entry.itemIndex,
      itemCount: this.itemCount,
      chunkIndex: entry.chunkIndex,
      chunkCount: entry.chunkCount,
      activeItemId: entry.itemId,
      activeWord: null,
      errorMessage: null,
    })

    let synthesized: SynthesizedChunk
    try {
      synthesized = await this.fetchChunk(this.cursor, session)
    } catch (error: unknown) {
      if (session !== this.sessionId) return
      const message =
        error instanceof Error && error.message ? error.message : 'Could not speak selection'
      this.updateSnapshot({
        status: 'error',
        activeWord: null,
        errorMessage: message,
      })
      return
    }

    if (session !== this.sessionId) return

    // Current chunk is ready — start prefetching upcoming chunks in order while this one plays.
    this.prefetchFollowing(this.cursor, session)

    try {
      const ctx = this.ensureAudioContext()
      if (ctx.state === 'suspended') {
        await ctx.resume()
      }
      if (session !== this.sessionId) return

      // Slice so decoding never detaches our cached ArrayBuffer.
      const decoded = await ctx.decodeAudioData(synthesized.audio.slice(0))
      if (session !== this.sessionId) return

      const source = ctx.createBufferSource()
      source.buffer = decoded
      source.connect(ctx.destination)
      this.activeSource = source

      source.onended = () => {
        if (session !== this.sessionId) return
        this.stopWordLoop()
        if (this.activeSource === source) {
          this.activeSource = null
        }

        const hasNext = this.cursor + 1 < this.queue.length
        if (!hasNext) {
          this.resetToIdle()
          this.onSessionFinish?.()
          return
        }

        if (this.snapshot.status === 'paused') {
          this.waitingToAdvanceAfterResume = true
          return
        }

        const delay = entry.pauseAfterMs
        if (delay <= 0) {
          this.cursor += 1
          void this.playCurrent(session)
          return
        }

        this.pauseTimer = this.scheduleTimer(() => {
          this.pauseTimer = null
          if (session !== this.sessionId) return
          if (this.snapshot.status === 'paused') {
            this.waitingToAdvanceAfterResume = true
            return
          }
          this.cursor += 1
          void this.playCurrent(session)
        }, delay)
      }

      this.activeChunkStartTime = ctx.currentTime ?? 0
      this.activeChunkTimings = synthesized.timings
      this.activeChunkEntry = entry
      this.activeWordTimingIndex = -1

      this.updateSnapshot({
        status: 'playing',
        mode: this.mode,
        itemIndex: entry.itemIndex,
        itemCount: this.itemCount,
        chunkIndex: entry.chunkIndex,
        chunkCount: entry.chunkCount,
        activeItemId: entry.itemId,
        activeWord: null,
        errorMessage: null,
      })

      source.start()
      this.startWordLoop(session)
    } catch (error: unknown) {
      if (session !== this.sessionId) return
      const message =
        error instanceof Error && error.message
          ? `Playback failed: ${error.message}`
          : 'Playback failed'
      this.updateSnapshot({
        status: 'error',
        activeWord: null,
        errorMessage: message,
      })
    }
  }

  private updateSnapshot(partial: Partial<PlaybackSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...partial }
    this.emit()
  }

  private emit(): void {
    const snap = this.getSnapshot()
    for (const listener of this.listeners) {
      listener(snap)
    }
  }
}
