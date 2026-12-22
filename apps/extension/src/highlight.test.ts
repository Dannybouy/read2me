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
  document.documentElement.scrollTop = 0
  Reflect.deleteProperty(document.documentElement, 'scrollHeight')
  Reflect.deleteProperty(document.documentElement, 'clientHeight')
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
  for (let i = 1; i <= 6; i++) {
    window.dispatchEvent(new WheelEvent('wheel', { deltaY: 10 }))
    articleEl.scrollTop = i * 10
    articleEl.dispatchEvent(new Event('scroll'))
  }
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

it('smooth-scrolls on block entry even when an active word is supplied and still above the lower bound', () => {
  const block = article()
  const docEl = document.documentElement
  Object.defineProperties(docEl, {
    scrollHeight: { value: 3000, configurable: true },
    clientHeight: { value: 800, configurable: true },
  })
  docEl.scrollTop = 0
  // Paragraph starts at 60% (480px) and extends past 68% (544px) to 78% (624px).
  vi.spyOn(block.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 480, 500, 144))
  // First word is at 60%–62%, still above the 68% threshold on its own.
  vi.spyOn(Range.prototype, 'getClientRects').mockReturnValue([new DOMRect(40, 480, 40, 18)] as unknown as DOMRectList)
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    frames.push(fn)
    return frames.length
  })

  const highlighter = new PageHighlighter()
  highlighter.setActive(block, { itemId: block.id, itemIndex: 0, wordIndex: 0, charStart: 0, charEnd: 5, word: 'First' })

  expect(frames.length).toBeGreaterThan(0)
  frames.shift()!(performance.now() + 400)
  expect(docEl.scrollTop).toBeGreaterThan(200)
  highlighter.clear()
})

function mockFrames() {
  const frames = new Map<number, FrameRequestCallback>()
  let id = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    frames.set(++id, fn)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  return (elapsed = 400) => {
    const pending = [...frames.values()]
    frames.clear()
    for (const fn of pending) fn(performance.now() + elapsed)
  }
}

function scrollPane(el: HTMLElement, height = 400) {
  el.style.overflowY = 'auto'
  Object.defineProperties(el, {
    scrollHeight: { value: 2400, configurable: true },
    clientHeight: { value: height, configurable: true },
  })
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, height))
}

it('scrolls an independently scrolling body when the document is locked', () => {
  const block = article()
  const frame = mockFrames()
  const body = document.body
  const html = document.documentElement
  const highlighter = new PageHighlighter()
  try {
    html.style.overflowY = 'hidden'
    scrollPane(body)
    body.style.scrollBehavior = 'smooth'
    const scroll = vi.spyOn(body, 'scrollTo')
    vi.spyOn(block.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 500, 250, 20))
    highlighter.setActive(block)
    frame()
    expect(scroll).toHaveBeenCalledWith({ top: 372, behavior: 'instant' })
  } finally {
    highlighter.clear()
    html.style.overflowY = ''
    body.style.cssText = ''
    body.scrollTop = 0
    Reflect.deleteProperty(body, 'scrollHeight')
    Reflect.deleteProperty(body, 'clientHeight')
  }
})

it('follows a word inside a block that is itself the scroll pane', () => {
  const block = article()
  const frame = mockFrames()
  scrollPane(block.element)
  vi.spyOn(Range.prototype, 'getClientRects').mockReturnValue([new DOMRect(40, 520, 40, 18)] as unknown as DOMRectList)
  const highlighter = new PageHighlighter()
  highlighter.setActive(block)
  highlighter.setActive(block, { itemId: block.id, itemIndex: 0, wordIndex: 2, charStart: 16, charEnd: 22, word: 'Second' })
  frame()
  highlighter.clear()
  expect(block.element.scrollTop).toBe(392)
})

it('uses the visible height of a fixed pane taller than the window', () => {
  const block = article()
  const pane = block.element.parentElement!
  const frame = mockFrames()
  scrollPane(pane, window.innerHeight + 100)
  pane.style.position = 'fixed'
  vi.spyOn(block.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, window.innerHeight, 250, 20))
  const highlighter = new PageHighlighter()
  highlighter.setActive(block)
  frame()
  highlighter.clear()
  expect(pane.scrollTop).toBeCloseTo(window.innerHeight * 0.68)
})

it('keeps following across blocks after horizontal wheels, sidebar scrolling and residual trackpad movement', () => {
  document.body.innerHTML = '<aside></aside><article><p>First paragraph.</p><p>Second paragraph.</p></article>'
  const [first, second] = extractBlocks(document)
  const pane = first.element.parentElement!
  const frame = mockFrames()
  scrollPane(pane)
  vi.spyOn(second.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 492, 250, 20))
  const highlighter = new PageHighlighter()
  highlighter.setActive(first)
  window.dispatchEvent(new WheelEvent('wheel', { deltaX: 12 }))
  const sidebar = document.querySelector('aside')!
  sidebar.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 10 }))
  sidebar.dispatchEvent(new Event('scroll'))
  window.dispatchEvent(new WheelEvent('wheel', { deltaY: 8 }))
  pane.scrollTop = 8
  pane.dispatchEvent(new Event('scroll'))
  highlighter.setActive(second)
  frame(100)
  const intermediate = pane.scrollTop
  window.dispatchEvent(new WheelEvent('wheel', { deltaY: 8 }))
  pane.dispatchEvent(new Event('scroll'))
  frame()
  highlighter.clear()
  expect(intermediate).toBeGreaterThan(8)
  expect(intermediate).toBeLessThan(372)
  expect(pane.scrollTop).toBe(372)
})

it('resumes follow immediately on the same paused word after a manual scroll', () => {
  const block = article()
  const frame = mockFrames()
  const pane = block.element.parentElement!
  scrollPane(pane)
  const word = { itemId: block.id, itemIndex: 0, wordIndex: 0, charStart: 0, charEnd: 5, word: 'First' }
  vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(() =>
    [new DOMRect(0, 180 - pane.scrollTop, 40, 18)] as unknown as DOMRectList)
  const highlighter = new PageHighlighter()
  highlighter.setActive(block, word)
  window.dispatchEvent(new WheelEvent('wheel', { deltaY: 450 }))
  pane.scrollTop = 450
  pane.dispatchEvent(new Event('scroll'))
  frame()
  highlighter.setActive(block, word)
  frame()
  expect(pane.scrollTop).toBe(450)
  highlighter.resetAutoScroll()
  highlighter.setActive(block, word)
  frame()
  highlighter.clear()
  expect(pane.scrollTop).toBe(52)
})

it('reveals a nested pane below the window while following the active block inside it', () => {
  const block = article()
  const pane = block.element.parentElement!
  const frame = mockFrames()
  scrollPane(pane)
  const start = window.innerHeight + 100
  vi.mocked(pane.getBoundingClientRect).mockReturnValue(new DOMRect(0, start, 600, 400))
  vi.spyOn(block.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, start + 500, 250, 20))
  const reveal = vi.spyOn(pane, 'scrollIntoView')
  const highlighter = new PageHighlighter()
  highlighter.setActive(block)
  frame()
  highlighter.clear()
  expect(reveal).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }))
  expect(pane.scrollTop).toBe(372)
})
