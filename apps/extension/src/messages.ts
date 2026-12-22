import type { EngineMode } from './settings.ts'

export type WordTiming = {
  word: string
  start: number
  end: number
  charStart: number
  charEnd: number
}

export type SelectionReadingCommand = { type: 'selection-reading-command' }

export type TogglePlayerCommand = { type: 'toggle-player-command' }

export type TogglePlayPauseCommand = { type: 'toggle-play-pause-command' }
export type SynthesisOptions = { voice?: string; speed?: number }
export type SynthesizeRequest = { type: 'synthesize'; text: string; engineMode?: EngineMode } & SynthesisOptions
export type VoiceInfo = { id: string; name: string; description: string }
export type FetchVoicesRequest = { type: 'fetch-voices'; engineMode?: EngineMode }
export type FetchVoicesResult = {
  type: 'fetch-voices-result'
  defaultVoice: string
  voices: VoiceInfo[]
}
export type FetchVoicesError = {
  type: 'fetch-voices-error'
  kind: SynthesizeErrorKind
  message: string
}

export type SynthesizeResult = {
  type: 'synthesize-result'
  audio: ArrayBuffer
  timings?: WordTiming[]
}

// TEMPORARY DEBUG TRANSCRIPT (safe to delete later)
export type DebugWordMessage = {
  type: 'debug-word'
  word: string
  newBlock?: boolean
  done?: boolean
}

export type SynthesizeErrorKind = 'server-unreachable' | 'synthesis-failed'

export type SynthesizeError = {
  type: 'synthesize-error'
  kind: SynthesizeErrorKind
  message: string
}

export function selectionReadingCommand(): SelectionReadingCommand {
  return { type: 'selection-reading-command' }
}

export function isSelectionReadingCommand(msg: unknown): msg is SelectionReadingCommand {
  return (
    typeof msg === 'object' &&
    msg !== null &&
    'type' in msg &&
    msg.type === 'selection-reading-command'
  )
}

export function togglePlayerCommand(): TogglePlayerCommand {
  return { type: 'toggle-player-command' }
}

export function isTogglePlayerCommand(msg: unknown): msg is TogglePlayerCommand {
  return (
    typeof msg === 'object' &&
    msg !== null &&
    'type' in msg &&
    msg.type === 'toggle-player-command'
  )
}

export function togglePlayPauseCommand(): TogglePlayPauseCommand {
  return { type: 'toggle-play-pause-command' }
}

export function isTogglePlayPauseCommand(msg: unknown): msg is TogglePlayPauseCommand {
  return isRecord(msg) && msg.type === 'toggle-play-pause-command'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function validMode(value: unknown): boolean {
  return value === undefined || value === 'browser' || value === 'server'
}

export function fetchVoicesRequest(engineMode?: EngineMode): FetchVoicesRequest {
  return { type: 'fetch-voices', engineMode }
}

export function isFetchVoicesRequest(msg: unknown): msg is FetchVoicesRequest {
  return isRecord(msg) && msg.type === 'fetch-voices' && validMode(msg.engineMode)
}

export function fetchVoicesResult(defaultVoice: string, voices: VoiceInfo[]): FetchVoicesResult {
  return { type: 'fetch-voices-result', defaultVoice, voices }
}

export function isVoiceList(value: unknown): value is VoiceInfo[] {
  return Array.isArray(value) && value.length > 0 && value.every(v =>
    isRecord(v) && typeof v.id === 'string' && typeof v.name === 'string' &&
    typeof v.description === 'string')
}

export function isFetchVoicesResult(msg: unknown): msg is FetchVoicesResult {
  return isRecord(msg) && msg.type === 'fetch-voices-result' &&
    typeof msg.defaultVoice === 'string' && isVoiceList(msg.voices)
}

export function fetchVoicesError(
  kind: SynthesizeErrorKind,
  message = DEFAULT_ERROR_MESSAGES[kind],
): FetchVoicesError {
  return { type: 'fetch-voices-error', kind, message }
}

export function isFetchVoicesError(msg: unknown): msg is FetchVoicesError {
  return isRecord(msg) && msg.type === 'fetch-voices-error' &&
    (msg.kind === 'server-unreachable' || msg.kind === 'synthesis-failed') &&
    typeof msg.message === 'string'
}

export function synthesizeRequest(text: string, options: Omit<SynthesizeRequest, 'type' | 'text'> = {}): SynthesizeRequest {
  return { type: 'synthesize', text, ...options }
}

export function isSynthesizeRequest(msg: unknown): msg is SynthesizeRequest {
  return (
    isRecord(msg) && msg.type === 'synthesize' && validMode(msg.engineMode) && typeof msg.text === 'string' &&
    (msg.voice === undefined || (typeof msg.voice === 'string' && !!msg.voice.trim())) &&
    (msg.speed === undefined || (typeof msg.speed === 'number' && msg.speed >= 0.5 && msg.speed <= 2.5))
  )
}

export function synthesizeResult(audio: ArrayBuffer, timings?: WordTiming[]): SynthesizeResult {
  return timings && timings.length > 0
    ? { type: 'synthesize-result', audio, timings }
    : { type: 'synthesize-result', audio }
}

export function isSynthesizeResult(msg: unknown): msg is SynthesizeResult {
  return (
    typeof msg === 'object' &&
    msg !== null &&
    'type' in msg &&
    msg.type === 'synthesize-result' &&
    'audio' in msg &&
    msg.audio instanceof ArrayBuffer
  )
}

// TEMPORARY DEBUG TRANSCRIPT (safe to delete later)
export function debugWordMessage(
  word: string,
  options?: { newBlock?: boolean; done?: boolean },
): DebugWordMessage {
  return {
    type: 'debug-word',
    word,
    ...(options?.newBlock ? { newBlock: true } : {}),
    ...(options?.done ? { done: true } : {}),
  }
}

export function isDebugWordMessage(msg: unknown): msg is DebugWordMessage {
  return (
    typeof msg === 'object' &&
    msg !== null &&
    'type' in msg &&
    msg.type === 'debug-word' &&
    'word' in msg &&
    typeof msg.word === 'string'
  )
}

const DEFAULT_ERROR_MESSAGES: Record<SynthesizeErrorKind, string> = {
  'server-unreachable': 'TTS server unreachable',
  'synthesis-failed': 'Synthesis failed',
}

export function synthesizeError(
  kind: SynthesizeErrorKind,
  message: string = DEFAULT_ERROR_MESSAGES[kind],
): SynthesizeError {
  return { type: 'synthesize-error', kind, message }
}

export function isSynthesizeError(msg: unknown): msg is SynthesizeError {
  return (
    typeof msg === 'object' &&
    msg !== null &&
    'type' in msg &&
    msg.type === 'synthesize-error' &&
    'kind' in msg &&
    (msg.kind === 'server-unreachable' || msg.kind === 'synthesis-failed') &&
    'message' in msg &&
    typeof msg.message === 'string'
  )
}

export type OffscreenRequest = {
  type: 'offscreen-synthesize'
  request: SynthesizeRequest
  tabId?: number
}

export function isOffscreenRequest(msg: unknown): msg is OffscreenRequest {
  return isRecord(msg) && msg.type === 'offscreen-synthesize' && isSynthesizeRequest(msg.request) &&
    (msg.tabId === undefined || Number.isInteger(msg.tabId))
}

export type EngineProgress = { type: 'engine-progress'; tabId: number; status: string }

export function isEngineProgress(msg: unknown): msg is EngineProgress {
  return isRecord(msg) && msg.type === 'engine-progress' &&
    Number.isInteger(msg.tabId) && typeof msg.status === 'string'
}
