import { afterEach, describe, expect, it, vi } from 'vitest'
import { showNotice } from './notice.ts'

describe('showNotice', () => {
  afterEach(() => {
    document.body.replaceChildren()
    vi.useRealTimers()
  })

  it('shows a short on-page notice with the given message', () => {
    showNotice('Nothing selected')

    const el = document.querySelector('[data-read2me-notice]')
    expect(el).not.toBeNull()
    expect(el?.textContent).toBe('Nothing selected')
  })

  it('replaces any existing notice instead of stacking', () => {
    showNotice('First')
    showNotice('Second')

    expect(document.querySelectorAll('[data-read2me-notice]')).toHaveLength(1)
    expect(document.querySelector('[data-read2me-notice]')?.textContent).toBe('Second')
  })

  it('removes the notice after a short delay', () => {
    vi.useFakeTimers()
    showNotice('Gone soon')

    expect(document.querySelector('[data-read2me-notice]')).not.toBeNull()
    vi.advanceTimersByTime(4000)
    expect(document.querySelector('[data-read2me-notice]')).toBeNull()
  })
})
