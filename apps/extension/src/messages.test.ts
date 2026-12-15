import { describe, expect, it } from 'vitest'
import {
  isSelectionReadingCommand,
  isSynthesizeError,
  isSynthesizeRequest,
  isSynthesizeResult,
  isToggleTestbarCommand,
  selectionReadingCommand,
  synthesizeError,
  synthesizeRequest,
  synthesizeResult,
  toggleTestbarCommand,
} from './messages.ts'

describe('message contract', () => {
  it('builds selection-reading command for content script', () => {
    expect(selectionReadingCommand()).toEqual({ type: 'selection-reading-command' })
  })

  it('recognizes selection-reading command', () => {
    expect(isSelectionReadingCommand({ type: 'selection-reading-command' })).toBe(true)
    expect(isSelectionReadingCommand({ type: 'other' })).toBe(false)
  })

  it('builds and recognizes toggle-testbar command', () => {
    expect(toggleTestbarCommand()).toEqual({ type: 'toggle-testbar-command' })
    expect(isToggleTestbarCommand({ type: 'toggle-testbar-command' })).toBe(true)
    expect(isToggleTestbarCommand({ type: 'other' })).toBe(false)
  })

  it('builds synthesize request with selection text', () => {
    expect(synthesizeRequest('Hello from Read2Me')).toEqual({
      type: 'synthesize',
      text: 'Hello from Read2Me',
    })
  })

  it('recognizes synthesize request', () => {
    expect(isSynthesizeRequest({ type: 'synthesize', text: 'hi' })).toBe(true)
    expect(isSynthesizeRequest({ type: 'synthesize' })).toBe(false)
    expect(isSynthesizeRequest({ type: 'other', text: 'hi' })).toBe(false)
  })

  it('builds synthesize result with audio bytes', () => {
    const audio = new Uint8Array([9, 8, 7]).buffer
    expect(synthesizeResult(audio)).toEqual({ type: 'synthesize-result', audio })
  })

  it('recognizes synthesize result', () => {
    const audio = new Uint8Array([9, 8, 7]).buffer
    expect(isSynthesizeResult({ type: 'synthesize-result', audio })).toBe(true)
    expect(isSynthesizeResult({ type: 'synthesize-result', audio: null })).toBe(false)
    expect(isSynthesizeResult({ type: 'synthesize' })).toBe(false)
  })

  it('builds synthesize error for unreachable server', () => {
    expect(synthesizeError('server-unreachable')).toEqual({
      type: 'synthesize-error',
      kind: 'server-unreachable',
      message: 'TTS server unreachable',
    })
  })

  it('builds synthesize error for failed synthesis with status detail', () => {
    expect(synthesizeError('synthesis-failed', 'Synthesis failed (422): bad text')).toEqual({
      type: 'synthesize-error',
      kind: 'synthesis-failed',
      message: 'Synthesis failed (422): bad text',
    })
  })

  it('recognizes synthesize error', () => {
    expect(
      isSynthesizeError({
        type: 'synthesize-error',
        kind: 'server-unreachable',
        message: 'TTS server unreachable',
      }),
    ).toBe(true)
    expect(isSynthesizeError({ type: 'synthesize-result' })).toBe(false)
  })
})
