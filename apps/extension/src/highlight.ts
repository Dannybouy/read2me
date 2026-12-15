import { createRangeForBlockSpan, type Block } from './extractor.ts'
import type { ActiveWord } from './playback.ts'
import { createSurface, isDarkBackground } from './surface.ts'

type Span = { start: number; end: number }
const sentences = new WeakMap<Block, Span[]>()

export function sentenceSpan(block: Block, offset: number): Span | undefined {
  let spans = sentences.get(block)
  if (!spans) {
    const parts = typeof Intl.Segmenter === 'function'
      ? Array.from(new Intl.Segmenter('en', { granularity: 'sentence' }).segment(block.text),
          part => part.segment)
      : block.text.split(/(?<=[.!?])(?=\s)/)
    let index = 0
    spans = parts.map(part => {
      const start = index + part.length - part.trimStart().length
      const end = index + part.trimEnd().length
      index += part.length
      return { start, end }
    })
    sentences.set(block, spans)
  }
  return spans.find(span => span.start <= offset && offset < span.end)
}

function boxes(range: Range | null): DOMRect[] {
  const rects = Array.from(range?.getClientRects?.() ?? [])
  // Ranges spanning inline elements can return both element and text rectangles.
  return rects.filter((rect, i) => rect.width > 0 && rect.height > 0 &&
    !rects.slice(0, i).some(prev => prev.left === rect.left && prev.top === rect.top &&
      prev.width === rect.width && prev.height === rect.height))
}

function positionMark(el: HTMLElement, rect: DOMRect, x: number, y: number): void {
  el.style.transform = `translate(${rect.left - x}px, ${rect.top - y}px)`
  el.style.width = `${rect.width + 2 * x}px`
  el.style.height = `${rect.height + 2 * y}px`
}

function findScrollContainer(el: HTMLElement, doc: Document): HTMLElement {
  const view = doc.defaultView
  const viewportHeight = view?.innerHeight || doc.documentElement.clientHeight || 0
  let cur: HTMLElement | null = el.parentElement
  while (cur && cur !== doc.body && cur !== doc.documentElement) {
    if (view && typeof view.getComputedStyle === 'function') {
      const overflowY = view.getComputedStyle(cur).overflowY
      const boundedToViewport = viewportHeight <= 0 || (cur.clientHeight > 0 && cur.clientHeight <= viewportHeight + 4)
      if (
        (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
        boundedToViewport &&
        cur.scrollHeight > cur.clientHeight + 4
      ) {
        return cur
      }
    }
    cur = cur.parentElement
  }
  return (doc.scrollingElement as HTMLElement | null) ?? doc.documentElement
}

function setScrollPosition(container: HTMLElement, doc: Document, top: number): void {
  const view = doc.defaultView
  const scrollingEl = doc.scrollingElement ?? doc.documentElement
  const isDocScroll =
    container === scrollingEl || container === doc.body || container === doc.documentElement
  const smoothCss =
    view && typeof view.getComputedStyle === 'function'
      ? view.getComputedStyle(isDocScroll ? doc.documentElement : container).scrollBehavior === 'smooth'
      : false

  if (smoothCss && isDocScroll && view && typeof view.scrollTo === 'function') {
    view.scrollTo({ top, behavior: 'instant' as ScrollBehavior })
    return
  }
  if (smoothCss && typeof container.scrollTo === 'function') {
    container.scrollTo({ top, behavior: 'instant' as ScrollBehavior })
    return
  }
  container.scrollTop = top
}

function getViewportBounds(container: HTMLElement, doc: Document): { top: number; height: number } {
  const scrollingEl = doc.scrollingElement ?? doc.documentElement
  if (container === scrollingEl || container === doc.body || container === doc.documentElement) {
    const height = doc.defaultView?.innerHeight || doc.documentElement.clientHeight || 0
    return { top: 0, height }
  }
  const rect = container.getBoundingClientRect()
  return { top: rect.top, height: rect.height }
}

function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3
}

export class PageHighlighter {
  private readonly doc: Document
  private readonly root: ShadowRoot
  private readonly layer: HTMLElement
  private readonly wash: HTMLElement
  private readonly chips: HTMLElement
  private block: Block | null = null
  private container: HTMLElement | null = null
  private word: ActiveWord | null = null
  private sentence?: Span
  private washRange: Range | null = null
  private wordRange: Range | null = null
  private previous?: DOMRect
  private layoutFrame: number | null = null
  private scrollAnimId: number | null = null
  private scrollTargetTop: number | null = null
  private userScrolledAway = false

  constructor(doc: Document = document) {
    this.doc = doc
    this.root = createSurface(doc, 'highlight-overlay', 2147483645)
    const host = this.root.host as HTMLElement
    host.style.inset = '0'
    host.style.pointerEvents = 'none'
    host.setAttribute('aria-hidden', 'true')
    this.root.innerHTML = `<style>
      #layer i { position:absolute; top:0; left:0; border-radius:5px; background:rgb(15 157 138 / 13%) }
      #layer #word i { border-radius:6px; background:rgb(15 157 138 / 28%) }
      #layer.dark i { background:rgb(45 212 191 / 18%) }
      #layer.dark #word i { background:rgb(45 212 191 / 34%) }
      @media (prefers-reduced-motion:no-preference) {
        .glide { transition:transform 115ms cubic-bezier(.22,1,.36,1),width 115ms cubic-bezier(.22,1,.36,1) }
      }
    </style><div id="layer"><div id="wash"></div><div id="word"></div></div>`
    this.layer = this.root.querySelector('#layer')!
    this.wash = this.root.querySelector('#wash')!
    this.chips = this.root.querySelector('#word')!
  }

  private manualScroll = (event: Event): void => {
    if (
      typeof event.composedPath === 'function' &&
      event.composedPath().some((node) => node instanceof Element && node.hasAttribute('data-read2me-ui'))
    ) {
      return
    }
    if (event.type === 'wheel' && 'deltaY' in event) {
      const deltaY = Number((event as WheelEvent).deltaY)
      if (Number.isFinite(deltaY) && deltaY !== 0 && Math.abs(deltaY) < 4) return
    }
    this.userScrolledAway = true
    this.cancelScrollAnimation()
  }

  private scheduleLayout = (): void => {
    if (this.layoutFrame !== null || !this.word) return
    this.layoutFrame = requestAnimationFrame(() => {
      this.layoutFrame = null
      this.updateClip()
      this.paint(true)
    })
  }

  private updateClip(): void {
    const view = this.doc.defaultView
    const host = this.root.host as HTMLElement
    if (!view || !this.container || this.container === this.doc.scrollingElement ||
        this.container === this.doc.documentElement) {
      host.style.clipPath = ''
      return
    }
    const { top, right, bottom, left } = this.container.getBoundingClientRect()
    host.style.clipPath = `inset(${top}px ${view.innerWidth - right}px ${view.innerHeight - bottom}px ${left}px)`
  }

  private cancelScrollAnimation(): void {
    if (this.scrollAnimId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.scrollAnimId)
    }
    this.scrollAnimId = null
    this.scrollTargetTop = null
  }

  /** Re-enable smooth follow-scrolling (e.g. when starting playback or clicking a block). */
  resetAutoScroll(): void {
    this.userScrolledAway = false
  }

  /** Smoothly scroll the nearest scroll container so `rect` sits comfortably in the reading band. */
  private smoothScrollIfNeeded(targetRect: DOMRect): void {
    if (this.userScrolledAway) return
    if (targetRect.width === 0 && targetRect.height === 0) return

    const container = this.container
    if (!container) return
    const { top: viewTop, height: viewHeight } = getViewportBounds(container, this.doc)
    if (viewHeight <= 0) return

    const relTop = targetRect.top - viewTop
    const relBottom = targetRect.bottom - viewTop
    const upperBound = viewHeight * 0.16
    const lowerBound = viewHeight * 0.68

    if (relTop >= upperBound && relBottom <= lowerBound) {
      return
    }

    // Place the target gently around 32% from the top of the reading viewport.
    const desiredRelTop = viewHeight * 0.32
    const delta = relTop - desiredRelTop
    const startScrollTop = container.scrollTop
    const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight)
    const targetScrollTop = Math.max(0, Math.min(maxScrollTop, startScrollTop + delta))

    if (Math.abs(targetScrollTop - startScrollTop) < 4) return
    if (
      this.scrollAnimId !== null &&
      this.scrollTargetTop !== null &&
      Math.abs(targetScrollTop - this.scrollTargetTop) < 40
    ) {
      return
    }

    this.cancelScrollAnimation()
    if (typeof requestAnimationFrame !== 'function' || typeof performance === 'undefined') {
      setScrollPosition(container, this.doc, targetScrollTop)
      return
    }

    const durationMs = 340
    const startTime = performance.now()
    this.scrollTargetTop = targetScrollTop
    const step = (now: number): void => {
      if (this.userScrolledAway) {
        this.scrollAnimId = null
        this.scrollTargetTop = null
        return
      }
      const progress = Math.min(1, (now - startTime) / durationMs)
      const nextTop = startScrollTop + (targetScrollTop - startScrollTop) * easeOutCubic(progress)
      setScrollPosition(container, this.doc, nextTop)
      if (progress < 1) {
        this.scrollAnimId = requestAnimationFrame(step)
      } else {
        this.scrollAnimId = null
        this.scrollTargetTop = null
      }
    }

    this.scrollAnimId = requestAnimationFrame(step)
  }

  setActive(block: Block | null, word: ActiveWord | null = null): void {
    if (!block) {
      if (this.block) this.clear()
      return
    }
    if (block !== this.block) {
      this.clear()
      this.block = block
      this.container = findScrollContainer(block.element, this.doc)
      this.updateClip()
      this.layer.classList.toggle('dark', isDarkBackground(block.element))
      this.doc.documentElement.append(this.root.host)
      const view = this.doc.defaultView
      view?.addEventListener('wheel', this.manualScroll, { passive: true })
      view?.addEventListener('touchmove', this.manualScroll, { passive: true })
      view?.addEventListener('scroll', this.scheduleLayout, true)
      view?.addEventListener('resize', this.scheduleLayout)
      this.smoothScrollIfNeeded(block.element.getBoundingClientRect())
    }
    if (this.word === word) return
    this.word = word
    this.wordRange = word ? createRangeForBlockSpan(block, word.charStart, word.charEnd) : null
    const next = word && this.wordRange ? sentenceSpan(block, word.charStart) : undefined
    const changed = this.sentence !== next
    if (changed) {
      this.sentence = next
      this.washRange = next ? createRangeForBlockSpan(block, next.start, next.end) : null
    }
    this.paint(false, changed)
  }

  private paint(reposition: boolean, updateWash = true): void {
    const rects = boxes(this.wordRange)
    if (updateWash) {
      this.wash.replaceChildren(...boxes(this.washRange).map(rect => {
        const mark = this.doc.createElement('i')
        positionMark(mark, rect, 2, 1)
        return mark
      }))
    }
    while (this.chips.childElementCount > rects.length) this.chips.lastElementChild!.remove()
    rects.forEach((rect, i) => {
      const chip = this.chips.children[i] as HTMLElement ?? this.doc.createElement('i')
      if (!chip.parentNode) this.chips.append(chip)
      chip.classList.toggle('glide', !reposition && !!this.previous && rects.length === 1 &&
        Math.abs(this.previous.top - rect.top) < 2 && Math.abs(this.previous.left - rect.left) < 180)
      positionMark(chip, rect, 3, 1.5)
    })
    this.previous = rects[0]
    if (this.block && this.previous && !reposition) {
      this.smoothScrollIfNeeded(this.previous)
    }
  }

  clear(): void {
    this.cancelScrollAnimation()
    if (this.layoutFrame !== null) cancelAnimationFrame(this.layoutFrame)
    this.layoutFrame = null
    const view = this.doc.defaultView
    view?.removeEventListener('wheel', this.manualScroll)
    view?.removeEventListener('touchmove', this.manualScroll)
    view?.removeEventListener('scroll', this.scheduleLayout, true)
    view?.removeEventListener('resize', this.scheduleLayout)
    this.block = null
    this.container = null
    this.word = null
    this.wordRange = null
    this.washRange = null
    this.previous = undefined
    this.sentence = undefined
    this.wash.replaceChildren()
    this.chips.replaceChildren()
    this.root.host.remove()
  }
}
