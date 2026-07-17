import { describe, expect, it } from 'vitest'
import { selectionForSpeech } from './selection.ts'

describe('selectionForSpeech', () => {
  it('returns the selection when it has non-whitespace text', () => {
    expect(selectionForSpeech('Hello from Read2Me')).toBe('Hello from Read2Me')
    expect(selectionForSpeech('  padded  ')).toBe('  padded  ')
  })

  it('returns null for empty or whitespace-only selection', () => {
    expect(selectionForSpeech('')).toBeNull()
    expect(selectionForSpeech('   ')).toBeNull()
    expect(selectionForSpeech('\n\t')).toBeNull()
  })
})
