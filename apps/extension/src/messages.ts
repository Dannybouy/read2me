export type WordTiming = {
  word: string
  start: number
  end: number
  charStart: number
  charEnd: number
}

export type SelectionReadingCommand = { type: 'selection-reading-command' }

export type ToggleTestbarCommand = { type: 'toggle-testbar-command' }

export type SynthesizeRequest = { type: 'synthesize'; text: string }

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

export function toggleTestbarCommand(): ToggleTestbarCommand {
  return { type: 'toggle-testbar-command' }
}

export function isToggleTestbarCommand(msg: unknown): msg is ToggleTestbarCommand {
  return (
    typeof msg === 'object' &&
    msg !== null &&
    'type' in msg &&
    msg.type === 'toggle-testbar-command'
  )
}

export function synthesizeRequest(text: string): SynthesizeRequest {
  return { type: 'synthesize', text }
}

export function isSynthesizeRequest(msg: unknown): msg is SynthesizeRequest {
  return (
    typeof msg === 'object' &&
    msg !== null &&
    'type' in msg &&
    msg.type === 'synthesize' &&
    'text' in msg &&
    typeof msg.text === 'string'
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
