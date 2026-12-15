import { describe, expect, it } from 'vitest'
import {
  fetchVoicesError, fetchVoicesRequest, fetchVoicesResult,
  isFetchVoicesError, isFetchVoicesRequest, isFetchVoicesResult,
  isTogglePlayPauseCommand, togglePlayPauseCommand,
  isSelectionReadingCommand,
  isSynthesizeError,
  isSynthesizeRequest,
  isSynthesizeResult,
  isTogglePlayerCommand,
  selectionReadingCommand,
  synthesizeError,
  synthesizeRequest,
  synthesizeResult,
  togglePlayerCommand,
} from './messages.ts'

describe('message contract', () => {
  it('builds selection-reading command for content script', () => {
    expect(selectionReadingCommand()).toEqual({ type: 'selection-reading-command' })
  })

  it('recognizes selection-reading command', () => {
    expect(isSelectionReadingCommand({ type: 'selection-reading-command' })).toBe(true)
    expect(isSelectionReadingCommand({ type: 'other' })).toBe(false)
  })

  it('builds and recognizes toggle-player command', () => {
    expect(togglePlayerCommand()).toEqual({ type: 'toggle-player-command' })
    expect(isTogglePlayerCommand({ type: 'toggle-player-command' })).toBe(true)
    expect(isTogglePlayerCommand({ type: 'other' })).toBe(false)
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

describe('voice catalog and playback messages', () => {
  it('recognizes play/pause separately from the toolbar toggle', () => {
    expect(togglePlayPauseCommand().type).toBe('toggle-play-pause-command')
    expect(isTogglePlayPauseCommand(togglePlayPauseCommand())).toBe(true)
    expect(isTogglePlayPauseCommand(togglePlayerCommand())).toBe(false)
  })

  it('validates optional synthesis parameters', () => {
    expect(isSynthesizeRequest(synthesizeRequest('Hi', { voice: 'am_puck', speed: 1.3 }))).toBe(true)
    for (const bad of [{ voice: 2 }, { voice: '' }, { speed: 3 }, { speed: NaN }, { speed: '1' }]) {
      expect(isSynthesizeRequest({ ...synthesizeRequest('Hi'), ...bad })).toBe(false)
    }
  })

  it('checks request, result rows and typed failures', () => {
    expect(isFetchVoicesRequest(fetchVoicesRequest())).toBe(true)
    const result = fetchVoicesResult('af_heart', [{ id: 'af_heart', name: 'Heart', description: 'Warm' }])
    expect(isFetchVoicesResult(result)).toBe(true)
    expect(isFetchVoicesResult({ ...result, voices: [{ name: 'Heart' }] })).toBe(false)
    expect(isFetchVoicesError(fetchVoicesError('server-unreachable'))).toBe(true)
    expect(isFetchVoicesError(result)).toBe(false)
  })
})
