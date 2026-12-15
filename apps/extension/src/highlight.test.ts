import { afterEach, expect, it, vi } from 'vitest'
import { extractBlocks } from './extractor.ts'
import { PageHighlighter, sentenceSpan } from './highlight.ts'

function article() {
  document.body.innerHTML = '<article><p>First sentence. Second <em>sentence</em> here!</p></article>'
  return extractBlocks(document)[0]!
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

it('caches sentence spans and excludes intervening spaces with either segmenter', () => {
  for (const fallback of [false, true]) {
    if (fallback) vi.stubGlobal('Intl', { Segmenter: undefined })
    const block = article()
    const first = sentenceSpan(block, 1)
    expect(first).toEqual({ start: 0, end: 15 })
    expect(sentenceSpan(block, 8)).toBe(first)
    expect(sentenceSpan(block, 24)).toEqual({ start: 16, end: block.text.length })
    expect(sentenceSpan(block, -1)).toBeUndefined()
  }
})

it('paints both tiers without editing text, glides on a line and repositions on nested scroll', () => {
  const block = article()
  block.element.parentElement!.style.backgroundColor = 'rgb(24, 24, 24)'
  const original = block.element.outerHTML
  const node = block.element.firstChild
  let y = 240
  const ranges: string[] = []
  vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function(this: Range) {
    ranges.push(this.toString())
    return (this.toString().endsWith('!')
      ? [new DOMRect(10, y, 120, 18), new DOMRect(10, y + 22, 30, 18)]
      : [new DOMRect(20, y, 35, 18)]) as unknown as DOMRectList
  })
  let layout!: FrameRequestCallback
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { layout = fn; return 1 })
  const highlighter = new PageHighlighter()
  const word = { itemId: block.id, itemIndex: 0, wordIndex: 2, charStart: 16, charEnd: 22, word: 'Second' }
  highlighter.setActive(block, word)
  const host = document.querySelector('[data-read2me-ui="highlight-overlay"]')!
  const root = host.shadowRoot!
  expect(host.classList.contains('dark')).toBe(false)
  expect(root.querySelector('#layer')!.classList.contains('dark')).toBe(true)
  expect(ranges).toEqual(['Second', 'Second sentence here!'])
  expect(root.querySelectorAll('#wash i')).toHaveLength(2)
  const chip = root.querySelector<HTMLElement>('#word i')!
  expect(chip.style.width).toBe('41px')
  expect(chip.style.height).toBe('21px')
  highlighter.setActive(block, { ...word, charStart: 23, charEnd: 31 })
  expect(chip.classList.contains('glide')).toBe(true)
  y += 22
  highlighter.setActive(block, { ...word, charStart: 32, charEnd: 36 })
  expect(chip.classList.contains('glide')).toBe(false)
  y -= 100
  block.element.parentElement!.dispatchEvent(new Event('scroll'))
  layout(0)
  expect(chip.style.transform).toContain('160.5px')
  expect(block.element.outerHTML).toBe(original)
  expect(block.element.firstChild).toBe(node)
  highlighter.setActive(null)
  expect(root.querySelectorAll('i')).toHaveLength(0)
  expect(host.isConnected).toBe(false)
})

it('clips the fixed overlay to the scrollable article and respects manual scrolling', () => {
  const block = article()
  const articleEl = block.element.parentElement!
  articleEl.style.overflowY = 'auto'
  Object.defineProperties(articleEl, {
    scrollHeight: { value: 1200 },
    clientHeight: { value: 400 },
  })
  vi.spyOn(articleEl, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 50, 600, 400))
  vi.spyOn(block.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(30, 600, 250, 20))
  const cancel = vi.fn()
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 45))
  vi.stubGlobal('cancelAnimationFrame', cancel)
  const highlighter = new PageHighlighter()
  highlighter.setActive(block)
  const overlay = document.querySelector<HTMLElement>('[data-read2me-ui="highlight-overlay"]')!
  expect(overlay.style.clipPath).toContain('inset(50px')
  window.dispatchEvent(new Event('wheel'))
  expect(cancel).toHaveBeenCalledWith(45)
  highlighter.clear()
})

it('skips full-page overflow-x wrapper containers and bypasses CSS scroll-behavior smooth', () => {
  document.body.innerHTML = '<div id="wrap"><article><p>Long page paragraph text.</p></article></div>'
  const wrap = document.getElementById('wrap')!
  wrap.style.overflowY = 'auto'
  Object.defineProperties(wrap, {
    scrollHeight: { value: 3600 },
    clientHeight: { value: 3500 },
  })
  const docEl = document.documentElement
  docEl.style.scrollBehavior = 'smooth'
  Object.defineProperties(docEl, {
    scrollHeight: { value: 3600, configurable: true },
    clientHeight: { value: 800, configurable: true },
  })
  const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    frames.push(fn)
    return frames.length
  })
  const block = extractBlocks(document)[0]!
  vi.spyOn(block.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 720, 400, 24))

  const highlighter = new PageHighlighter()
  highlighter.setActive(block)
  expect(frames.length).toBeGreaterThan(0)
  frames.shift()!(performance.now() + 400)
  expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'instant' }))

  docEl.style.scrollBehavior = ''
  highlighter.clear()
})
