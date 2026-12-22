import { chunkText, type ChunkOptions } from './chunker.ts'
import { DEFAULT_SETTINGS, normalizeSpeed, VOICE_SAMPLE_TEXT, type EngineMode, type Settings } from './settings.ts'
import type { SynthesizeErrorKind, WordTiming } from './messages.ts'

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

export type PlaybackSnapshot = Settings & {
  remainingSeconds: number
  totalSeconds: number
  progress: number
  errorKind: SynthesizeErrorKind | null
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
export type SynthesizeFn = (text: string, options: Settings) => Promise<SynthesizeOutput>
export type PlaybackListener = (snapshot: PlaybackSnapshot) => void
export type WordChangeListener = (word: ActiveWord, isNewItem: boolean) => void

export type AudioBufferSourceLike = {
  buffer: AudioBuffer | null
  onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null
  connect(destination: AudioDestinationNode): void
  playbackRate?: { value: number }
  start(when?: number, offset?: number): void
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
  /** Debounce before re-synthesizing the active chunk on mid-read speed change (ms). */
  speedTransitionDebounceMs?: number
}

type QueueEntry = {
  itemIndex: number
  itemId: string
  chunkIndex: number
  chunkCount: number
  text: string
  startOffset: number
  estimatedSeconds: number
  pauseAfterMs: number
}

const DEFAULT_PREFETCH_AHEAD = 2
const DEFAULT_MAX_CACHE_ENTRIES = 40

export function estimateReadingSeconds(items: Pick<PlayableItem, 'text'>[], speed = 1): number {
  const words = items.reduce((sum, item) => sum + (item.text.match(/\S+/g)?.length ?? 0), 0)
  return words * 60 / (160 * speed)
}

export function isReading(status: PlaybackStatus): boolean {
  return status === 'playing' || status === 'paused' || status === 'loading'
}

const INITIAL_SNAPSHOT: PlaybackSnapshot = {
  ...DEFAULT_SETTINGS,
  remainingSeconds: 0,
  totalSeconds: 0,
  progress: 0,
  errorKind: null,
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
  private readonly speedTransitionDebounceMs: number

  private audioContext: AudioContextLike | null = null
  private activeSource: AudioBufferSourceLike | null = null
  private pauseTimer: ReturnType<typeof setTimeout> | null = null
  private speedDebounceTimer: ReturnType<typeof setTimeout> | null = null
  private speedHandoffTimer: ReturnType<typeof setTimeout> | null = null
  private speedTransitionId = 0
  private waitingToAdvanceAfterResume = false

  // Word-sync loop state for the currently playing chunk.
  private wordFrameId: number | null = null
  private decoded: AudioBuffer | null = null
  private activeChunkSynthSpeed = 1
  private activeChunkMediaOffsetSec = 0
  private activeChunkWallAnchorSec = 0
  private pendingPause = false
  private pausedSpeedChange = false
  private pausedTargetCharStart: number | null = null
  private pausedTargetFraction = 0
  private durations = new Map<string, number>()
  private totalSeconds = 0
  private beforeCursor = 0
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

  private inflight = new Map<string, Promise<SynthesizedChunk>>()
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
    this.speedTransitionDebounceMs = Math.max(0, options.speedTransitionDebounceMs ?? 180)
  }

  getSnapshot(): PlaybackSnapshot {
    const elapsed = this.beforeCursor + this.mediaPosition()
    const totalSeconds = this.totalSeconds
    return {
      ...this.snapshot,
      totalSeconds,
      remainingSeconds: Math.max(0, totalSeconds - elapsed),
      progress: totalSeconds ? Math.min(1, elapsed / totalSeconds) : 0,
    }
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
          estimatedSeconds: estimateReadingSeconds([chunk]),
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

  private mediaPosition(now = this.audioContext?.currentTime ?? 0): number {
    const elapsed = this.activeSource && this.snapshot.status === 'playing'
      ? Math.max(0, now - this.activeChunkWallAnchorSec) : 0
    return this.activeChunkMediaOffsetSec + elapsed
  }

  private anchorClock(): void {
    const now = this.audioContext?.currentTime ?? 0
    this.activeChunkMediaOffsetSec = this.mediaPosition(now)
    this.activeChunkWallAnchorSec = now
  }

  private clearSpeedTransition(): void {
    this.speedTransitionId += 1
    if (this.speedDebounceTimer !== null) {
      this.clearTimer(this.speedDebounceTimer)
      this.speedDebounceTimer = null
    }
    if (this.speedHandoffTimer !== null) {
      this.clearTimer(this.speedHandoffTimer)
      this.speedHandoffTimer = null
    }
  }

  private key(entry: QueueEntry): string {
    return `${this.snapshot.engineMode}|${this.snapshot.voice}|${this.snapshot.speed.toFixed(2)}|${entry.text}`
  }

  private duration(index: number): number {
    if (index === this.cursor && this.decoded?.duration) {
      return this.decoded.duration
    }
    const entry = this.queue[index]!
    return this.durations.get(this.key(entry)) ?? Math.max(0.4, entry.estimatedSeconds / this.snapshot.speed)
  }

  // Recalculate only when the timeline changes, never on every animation frame.
  private updateTimeline(): void {
    this.beforeCursor = 0
    this.totalSeconds = 0
    for (let i = 0; i < this.queue.length; i++) {
      if (i === this.cursor) this.beforeCursor = this.totalSeconds
      this.totalSeconds += this.duration(i)
    }
  }

  private findNextWordOffset(
    newTimings: WordTiming[],
    oldTimings: WordTiming[],
    oldWordIdx: number,
    oldPos: number,
    oldDuration: number,
    newDuration: number,
  ): number | null {
    if (newTimings.length > 0) {
      const oldWord = oldWordIdx >= 0 ? oldTimings[oldWordIdx] : undefined
      let nextTiming: WordTiming | undefined
      if (oldWord && oldWord.charEnd >= 0) {
        nextTiming = newTimings.find((t) => t.charStart >= oldWord.charEnd)
      }
      if (!nextTiming) {
        const fallbackIdx = oldWordIdx >= 0 ? oldWordIdx + 1 : 0
        nextTiming = newTimings[fallbackIdx]
      }
      return nextTiming ? nextTiming.start : null
    }
    if (oldDuration > 0 && newDuration > 0) {
      return Math.min(newDuration, Math.max(0, (oldPos / oldDuration) * newDuration))
    }
    return null
  }

  private async transitionCurrentChunkSpeed(
    session: number,
    transitionId: number,
    targetSpeed: number,
  ): Promise<void> {
    if (
      session !== this.sessionId ||
      transitionId !== this.speedTransitionId ||
      this.snapshot.status !== 'playing' ||
      this.snapshot.speed !== targetSpeed ||
      this.activeChunkSynthSpeed === targetSpeed
    ) {
      return
    }

    const oldDecoded = this.decoded
    const entry = this.queue[this.cursor]
    if (!oldDecoded || !entry) return

    // If this chunk is nearly finished, let it end naturally and advance straight into the
    // already-prefetched next chunk at the new native Kokoro speed.
    const remainingInChunk = (oldDecoded.duration ?? 0) - this.mediaPosition()
    if (remainingInChunk < 0.65) return

    const key = this.key(entry)
    let synthesized: SynthesizedChunk
    let newDecoded: AudioBuffer
    try {
      const ctx = this.ensureAudioContext()
      synthesized = await this.fetchChunk(this.cursor)
      if (
        session !== this.sessionId ||
        transitionId !== this.speedTransitionId ||
        this.snapshot.status !== 'playing' ||
        this.snapshot.speed !== targetSpeed
      ) {
        return
      }
      newDecoded = await ctx.decodeAudioData(synthesized.audio.slice(0))
    } catch {
      // Keep playing the current natural-pitch audio uninterrupted.
      return
    }

    if (
      session !== this.sessionId ||
      transitionId !== this.speedTransitionId ||
      this.snapshot.status !== 'playing' ||
      this.snapshot.speed !== targetSpeed ||
      this.activeChunkEntry !== entry
    ) {
      return
    }

    if (newDecoded.duration) this.durations.set(key, newDecoded.duration)

    const oldPos = this.mediaPosition()
    const oldTimings = this.activeChunkTimings
    const oldWordIdx = findActiveWordIndex(oldTimings, oldPos)
    const oldWord = oldWordIdx >= 0 ? oldTimings[oldWordIdx] : undefined

    const handoffOffset = this.findNextWordOffset(
      synthesized.timings,
      oldTimings,
      oldWordIdx,
      oldPos,
      oldDecoded.duration ?? 0,
      newDecoded.duration ?? 0,
    )
    if (handoffOffset === null) return
    if (newDecoded.duration && newDecoded.duration - handoffOffset < 0.25) return

    const waitMs = oldWord ? Math.max(0, Math.min(350, (oldWord.end - oldPos) * 1000)) : 0

    const commitSwap = () => {
      this.speedHandoffTimer = null
      if (
        session !== this.sessionId ||
        transitionId !== this.speedTransitionId ||
        this.snapshot.status !== 'playing' ||
        this.snapshot.speed !== targetSpeed ||
        this.activeChunkEntry !== entry
      ) {
        return
      }
      this.decoded = newDecoded
      this.activeChunkTimings = synthesized.timings
      this.activeChunkSynthSpeed = targetSpeed
      this.updateTimeline()
      this.stopSource()
      this.startSource(session, handoffOffset, false)
    }

    if (waitMs > 15) {
      this.speedHandoffTimer = this.scheduleTimer(commitSwap, waitMs)
    } else {
      commitSwap()
    }
  }

  setSpeed(next: number): void {
    const speed = normalizeSpeed(next)
    if (speed === this.snapshot.speed) return
    this.anchorClock()
    this.snapshot.speed = speed
    this.clearSpeedTransition()
    this.inflight.clear()
    this.updateTimeline()

    const status = this.snapshot.status
    if (status === 'loading') {
      const offset = this.activeChunkMediaOffsetSec
      const paused = this.pendingPause
      this.cancelActiveSession()
      void this.playCurrent(this.sessionId, offset, paused)
      return
    }

    if (status === 'paused') {
      const oldDuration = this.decoded?.duration ?? 0
      this.pausedTargetCharStart = this.snapshot.activeWord?.charStart ?? null
      this.pausedTargetFraction = oldDuration > 0 ? Math.min(1, this.mediaPosition() / oldDuration) : 0
      this.pausedSpeedChange = speed !== this.activeChunkSynthSpeed
      if (this.pausedSpeedChange) {
        void this.fetchChunk(this.cursor).catch(() => {})
        void this.prefetchFollowing(this.cursor, this.sessionId)
      }
      this.emit()
      return
    }

    if (status === 'playing') {
      const session = this.sessionId
      void this.prefetchFollowing(this.cursor, session)
      if (speed !== this.activeChunkSynthSpeed) {
        const transitionId = this.speedTransitionId
        const trigger = () => {
          this.speedDebounceTimer = null
          void this.transitionCurrentChunkSpeed(session, transitionId, speed)
        }
        if (this.speedTransitionDebounceMs > 0) {
          this.speedDebounceTimer = this.scheduleTimer(trigger, this.speedTransitionDebounceMs)
        } else {
          trigger()
        }
      }
      this.emit()
      return
    }

    this.emit()
  }

  setEngineMode(engineMode: EngineMode): void {
    if (!isReading(this.snapshot.status)) this.updateSnapshot({ engineMode })
  }

  setVoice(voice: string): void {
    if (isReading(this.snapshot.status) || !voice.trim()) return
    this.updateSnapshot({ voice })
  }

  async seekBy(deltaSeconds: number): Promise<void> {
    if (!isReading(this.snapshot.status) || !Number.isFinite(deltaSeconds)) return
    const paused = this.snapshot.status === 'paused' || this.pendingPause
    let target = this.cursor
    let offset = this.mediaPosition() + deltaSeconds
    while (offset < 0 && target > 0) offset += this.duration(--target)
    while (target < this.queue.length - 1 && offset >= this.duration(target)) {
      offset -= this.duration(target++)
    }
    // Clamp the upper bound only after decoding. The last estimate can be too short.
    offset = Math.max(0, offset)
    if (target === this.cursor && this.decoded && !this.pausedSpeedChange) {
      this.clearSpeedTransition()
      this.stopSource()
      this.startSource(this.sessionId, offset, paused)
      return
    }
    this.cancelActiveSession()
    this.cursor = target
    await this.playCurrent(this.sessionId, offset, paused)
  }

  async retry(): Promise<void> {
    if (this.snapshot.status !== 'error') return
    const offset = this.activeChunkMediaOffsetSec
    const paused = this.pendingPause
    this.cancelActiveSession()
    await this.playCurrent(this.sessionId, offset, paused)
  }

  async pause(): Promise<void> {
    if (this.snapshot.status !== 'playing') return
    const session = this.sessionId
    this.clearSpeedTransition()
    this.stopWordLoop()
    if (this.pauseTimer !== null) {
      this.clearTimer(this.pauseTimer)
      this.pauseTimer = null
      this.waitingToAdvanceAfterResume = true
    }
    if (this.audioContext?.state === 'running') await this.audioContext.suspend()
    if (session !== this.sessionId) return
    this.anchorClock()
    this.updateSnapshot({ status: 'paused' })
  }

  async resume(): Promise<void> {
    if (this.snapshot.status !== 'paused') return
    const session = this.sessionId
    this.anchorClock()
    if (this.audioContext?.state === 'suspended') await this.audioContext.resume()
    if (session !== this.sessionId) return
    if (this.pausedSpeedChange && this.activeChunkEntry && !this.waitingToAdvanceAfterResume) {
      const targetCharStart = this.pausedTargetCharStart
      const targetFraction = this.pausedTargetFraction
      const entry = this.activeChunkEntry
      const chunkLocalCharStart =
        targetCharStart !== null && targetCharStart >= 0 && entry.startOffset >= 0
          ? Math.max(0, targetCharStart - entry.startOffset)
          : null
      this.pausedSpeedChange = false
      this.pausedTargetCharStart = null
      this.stopSource()
      await this.playCurrent(session, 0, false, {
        charStart: chunkLocalCharStart,
        fraction: targetFraction,
      })
      return
    }
    this.updateSnapshot({ status: 'playing' })
    if (this.waitingToAdvanceAfterResume) {
      this.waitingToAdvanceAfterResume = false
      this.cursor += 1
      await this.playCurrent(session)
    } else if (this.activeSource) {
      this.startWordLoop(session)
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

  private syncWord(): void {
    const entry = this.activeChunkEntry
    if (!entry) return
    const idx = findActiveWordIndex(this.activeChunkTimings, this.mediaPosition())
    if (idx < 0 || idx === this.activeWordTimingIndex) return
    this.activeWordTimingIndex = idx
    const timing = this.activeChunkTimings[idx]!
    const mapped = entry.startOffset >= 0 && timing.charStart >= 0 && timing.charEnd >= 0
    const activeWord: ActiveWord = {
      word: timing.word,
      itemIndex: entry.itemIndex,
      itemId: entry.itemId,
      charStart: mapped ? entry.startOffset + timing.charStart : -1,
      charEnd: mapped ? entry.startOffset + timing.charEnd : -1,
      wordIndex: idx,
    }
    const isNewItem = this.lastAnnouncedItemIndex !== entry.itemIndex
    this.lastAnnouncedItemIndex = entry.itemIndex
    this.updateSnapshot({ activeWord })
    this.onWordChange?.(activeWord, isNewItem)
  }

  private startWordLoop(session: number): void {
    this.stopWordLoop()
    let lastSecond = Math.ceil(this.getSnapshot().remainingSeconds)
    const tick = (): void => {
      if (session !== this.sessionId || this.snapshot.status !== 'playing') return
      const previousWord = this.activeWordTimingIndex
      this.syncWord()
      const position = this.mediaPosition()
      const second = Math.ceil(this.totalSeconds - this.beforeCursor - position)
      if (second !== lastSecond && previousWord === this.activeWordTimingIndex) this.emit()
      lastSecond = second
      this.wordFrameId = this.requestFrame(tick)
    }
    tick()
  }

  private cancelActiveSession(): void {
    this.sessionId += 1
    this.clearSpeedTransition()
    this.stopSource()
    this.inflight.clear()
    this.decoded = null
    this.pendingPause = false
    this.pausedSpeedChange = false
    this.pausedTargetCharStart = null
    this.pausedTargetFraction = 0
    this.activeChunkMediaOffsetSec = 0
    this.activeChunkTimings = []
    this.activeChunkEntry = null
    this.activeWordTimingIndex = -1
  }

  private stopSource(): void {
    this.stopWordLoop()
    this.waitingToAdvanceAfterResume = false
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
    this.clearSpeedTransition()
    this.stopWordLoop()
    this.decoded = null
    this.pausedSpeedChange = false
    this.pausedTargetCharStart = null
    this.pausedTargetFraction = 0
    this.activeChunkEntry = null
    this.activeChunkTimings = []
    this.activeChunkMediaOffsetSec = 0
    this.totalSeconds = 0
    this.beforeCursor = 0
    this.mode = 'none'
    this.itemCount = 0
    this.queue = []
    this.itemFirstQueueIndex.clear()
    this.cursor = 0
    this.lastAnnouncedItemIndex = -1
    const { voice, speed, engineMode } = this.snapshot
    this.snapshot = { ...INITIAL_SNAPSHOT, voice, speed, engineMode }
    this.emit()
  }

  private ensureAudioContext(): AudioContextLike {
    if (!this.audioContext) {
      this.audioContext = this.createAudioContext()
    }
    return this.audioContext
  }

  private fetchChunk(index: number): Promise<SynthesizedChunk> {
    const entry = this.queue[index]!
    const key = this.key(entry)
    const cached = this.audioCache.get(key)
    if (cached) {
      this.audioCache.delete(key)
      this.audioCache.set(key, cached)
      return Promise.resolve(cached)
    }

    const existing = this.inflight.get(key)
    if (existing) return existing

    const { voice, speed, engineMode } = this.snapshot
    const promise = this.synthesize(entry.text, { voice, speed, engineMode }).then((raw) => {
      const synthesized = normalizeSynthOutput(raw)
      if (this.maxCacheEntries > 0) {
        this.audioCache.set(key, synthesized)
        if (this.audioCache.size > this.maxCacheEntries) {
          this.audioCache.delete(this.audioCache.keys().next().value!)
        }
      }
      return synthesized
    }).finally(() => {
      if (this.inflight.get(key) === promise) this.inflight.delete(key)
    })
    this.inflight.set(key, promise)
    return promise
  }

  private async prefetchFollowing(fromIndex: number, session: number): Promise<void> {
    const speed = this.snapshot.speed
    for (let offset = 1; offset <= this.prefetchAhead; offset++) {
      const target = fromIndex + offset
      if (session !== this.sessionId || speed !== this.snapshot.speed ||
          fromIndex !== this.cursor || target >= this.queue.length) break
      try {
        await this.fetchChunk(target)
      } catch {
        // Retry when playback reaches this chunk.
      }
    }
  }

  private async playCurrent(
    session: number,
    offset = 0,
    paused = false,
    resumeTarget?: { charStart: number | null; fraction: number },
  ): Promise<void> {
    if (session !== this.sessionId) return
    const entry = this.queue[this.cursor]!
    const key = this.key(entry)
    this.decoded = null
    this.pendingPause = paused
    this.pausedSpeedChange = false
    this.activeChunkSynthSpeed = this.snapshot.speed
    this.activeChunkMediaOffsetSec = offset
    this.updateTimeline()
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
      errorKind: null,
    })

    try {
      const ctx = this.ensureAudioContext()
      const [synthesized] = await Promise.all([
        this.fetchChunk(this.cursor),
        !paused && ctx.state === 'suspended' ? ctx.resume() : undefined,
      ])
      if (session !== this.sessionId) return
      void this.prefetchFollowing(this.cursor, session)
      const decoded = await ctx.decodeAudioData(synthesized.audio.slice(0))
      if (session !== this.sessionId) return
      this.decoded = decoded
      if (decoded.duration) this.durations.set(key, decoded.duration)
      this.activeChunkEntry = entry
      this.activeChunkTimings = synthesized.timings
      this.updateTimeline()
      let resolvedOffset = offset
      if (resumeTarget) {
        const matched =
          resumeTarget.charStart !== null
            ? synthesized.timings.find((t) => t.charStart >= resumeTarget.charStart!)
            : undefined
        resolvedOffset = matched
          ? matched.start
          : (decoded.duration ?? 0) * resumeTarget.fraction
      }
      this.startSource(session, resolvedOffset, paused)
    } catch (error: unknown) {
      if (session !== this.sessionId) return
      this.stopSource()
      this.updateSnapshot({
        status: 'error',
        activeWord: null,
        errorKind: typeof error === 'object' && error !== null && 'kind' in error &&
          error.kind === 'server-unreachable' ? 'server-unreachable' : 'synthesis-failed',
        errorMessage: error instanceof Error ? error.message : 'Playback failed',
      })
    }
  }

  private startSource(session: number, offset: number, paused: boolean): void {
    const ctx = this.audioContext!
    const buffer = this.decoded!
    const limit = Math.max(0, (buffer.duration ?? Infinity) - 0.001)
    let start = Math.min(offset, limit)
    if (start > 0 && this.activeChunkTimings.length) {
      const nearest = this.activeChunkTimings.reduce((a, b) =>
        Math.abs(b.start - start) < Math.abs(a.start - start) ? b : a)
      start = Math.max(0, Math.min(nearest.start, limit))
    }

    const source = ctx.createBufferSource()
    source.buffer = buffer
    if (source.playbackRate) source.playbackRate.value = 1
    source.connect(ctx.destination)
    this.activeSource = source
    source.onended = () => {
      if (session !== this.sessionId || this.activeSource !== source) return
      this.stopWordLoop()
      this.activeChunkMediaOffsetSec = buffer.duration ?? this.mediaPosition()
      this.activeSource = null
      source.disconnect?.()
      if (this.cursor + 1 >= this.queue.length) {
        this.resetToIdle()
        this.onSessionFinish?.()
        return
      }
      const advance = () => {
        if (session !== this.sessionId) return
        this.pauseTimer = null
        if (this.snapshot.status === 'paused') {
          this.waitingToAdvanceAfterResume = true
          return
        }
        this.cursor++
        void this.playCurrent(session)
      }
      const delay = this.queue[this.cursor]!.pauseAfterMs
      if (delay > 0) this.pauseTimer = this.scheduleTimer(advance, delay)
      else advance()
    }

    this.activeChunkWallAnchorSec = ctx.currentTime ?? 0
    this.activeChunkMediaOffsetSec = start
    this.activeWordTimingIndex = -1
    this.pendingPause = false
    source.start(0, start)
    this.updateSnapshot({ status: paused ? 'paused' : 'playing', activeWord: null })
    if (paused) this.syncWord()
    else this.startWordLoop(session)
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

/** Auditions have their own lifetime and never enter the reading queue. */
export class VoicePreview {
  private readonly cache = new Map<string, ArrayBuffer>()
  private readonly synthesize: SynthesizeFn
  private readonly createContext: () => AudioContextLike
  private ctx?: AudioContextLike
  private source?: AudioBufferSourceLike
  private session = 0

  constructor(synthesize: SynthesizeFn, createContext = (): AudioContextLike => new AudioContext()) {
    this.synthesize = synthesize
    this.createContext = createContext
  }

  stop(): void {
    this.session++
    if (this.source) {
      this.source.onended = null
      this.source.stop()
      this.source.disconnect?.()
      this.source = undefined
    }
  }

  async play(voice: string, ended: () => void, engineMode = DEFAULT_SETTINGS.engineMode): Promise<void> {
    this.stop()
    const session = this.session
    const ctx = this.ctx ??= this.createContext()
    if (ctx.state === 'suspended') await ctx.resume()
    const key = `${engineMode}|${voice}`
    let audio = this.cache.get(key)
    if (!audio) {
      audio = normalizeSynthOutput(await this.synthesize(VOICE_SAMPLE_TEXT, { voice, speed: 1, engineMode })).audio
      this.cache.set(key, audio)
    }
    if (session !== this.session) return
    const buffer = await ctx.decodeAudioData(audio.slice(0))
    if (session !== this.session) return
    const source = this.source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(ctx.destination)
    source.onended = () => {
      if (session !== this.session) return
      this.source = undefined
      source.disconnect?.()
      ended()
    }
    source.start()
  }
}
