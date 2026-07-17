export type SelectionReadingCommand = { type: 'selection-reading-command' }

export type SynthesizeRequest = { type: 'synthesize'; text: string }

export type SynthesizeResult = { type: 'synthesize-result'; audio: ArrayBuffer }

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
