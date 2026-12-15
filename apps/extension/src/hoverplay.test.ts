import { expect, it, vi } from 'vitest'
import { extractBlocks } from './extractor.ts'
import { HoverPlay, gutterPosition } from './hoverplay.ts'
import { PlaybackController } from './playback.ts'

it('centers on the first line and tucks above flush-left content', () => {
  const line = new DOMRect(100, 80, 80, 20)
  expect(gutterPosition(new DOMRect(100, 80, 200, 100), line, 800)).toEqual({ left: 62, top: 75 })
  expect(gutterPosition(new DOMRect(0, 80, 200, 100), line, 320)).toEqual({ left: 8, top: 48 })
})

it('stays visible crossing the gutter and toggles only the current paragraph', () => {
  vi.useFakeTimers()
  document.body.innerHTML = '<article><p>First block text.</p><p>Another block of text.</p></article>'
  const blocks = extractBlocks(document)
  const start = vi.fn()
  const toggle = vi.fn()
  const hover = new HoverPlay(start, toggle)
  const snapshot = new PlaybackController({ synthesize: vi.fn() }).getSnapshot()
  const move = (el: Element) => el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, composed: true }))
  hover.setBlocks(blocks)
  hover.setEnabled(true)
  move(blocks[0]!.element)
  const host = document.querySelector('[data-read2me-ui="hoverplay"]')!
  const button = host.shadowRoot!.querySelector('button')!
  move(document.body)
  vi.advanceTimersByTime(90)
  move(button)
  vi.advanceTimersByTime(250)
  expect(host.isConnected).toBe(true)
  button.click()
  expect(start).toHaveBeenCalledWith(0)
  for (const status of ['playing', 'paused'] as const) {
    hover.render({ ...snapshot, mode: 'page', itemIndex: 0, status })
    expect(button.getAttribute('aria-label')).toBe(status === 'playing' ? 'Pause' : 'Resume')
    button.click()
  }
  expect(toggle).toHaveBeenCalledTimes(2)
  move(blocks[1]!.element)
  button.click()
  expect(start).toHaveBeenLastCalledWith(1)
  hover.setEnabled(false)
  move(blocks[0]!.element)
  expect(host.isConnected).toBe(false)
  vi.useRealTimers()
})
