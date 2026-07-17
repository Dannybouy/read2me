export type SelectionReadingCommand = { type: 'selection-reading-command' }

export type SynthesizeRequest = { type: 'synthesize'; text: string }

export type SynthesizeResult = { type: 'synthesize-result'; audio: ArrayBuffer }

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

export function synthesizeResult(audio: ArrayBuffer): SynthesizeResult {
  return { type: 'synthesize-result', audio }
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
