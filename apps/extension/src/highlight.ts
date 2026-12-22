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

function documentScroller(doc: Document): HTMLElement {
  return (doc.scrollingElement as HTMLElement | null) ?? doc.documentElement
}

function findScrollContainer(el: HTMLElement, doc: Document): HTMLElement {
  const view = doc.defaultView
  const viewportHeight = view?.innerHeight || doc.documentElement.clientHeight || 0
  const root = documentScroller(doc)
  // A run can be owned by the scrolling element itself (e.g. loose text in a div).
  for (let cur: HTMLElement | null = el; cur && cur !== root && cur !== doc.documentElement; cur = cur.parentElement) {
    if (!view || cur.clientHeight <= 0 || cur.scrollHeight <= cur.clientHeight + 4) continue
    const style = view.getComputedStyle(cur)
    if (!['auto', 'scroll', 'overlay'].includes(style.overflowY)) continue
    // Chrome propagates body overflow to the viewport when html has visible overflow.
    if (cur === doc.body && view.getComputedStyle(doc.documentElement).overflowY === 'visible') continue
    // Ignore tall page wrappers with incidental overflow, but keep fixed reading panes.
    if (viewportHeight && cur.clientHeight > viewportHeight + 4 && style.position !== 'fixed' &&
        root.scrollHeight > root.clientHeight + 4) continue
    return cur
  }
  return root
}

function setScrollPosition(container: HTMLElement, doc: Document, top: number): void {
  // We already animate each frame. Never start a second CSS smooth scroll.
  const target = container === documentScroller(doc) ? doc.defaultView : container
  if (target) target.scrollTo({ top, behavior: 'instant' })
  else container.scrollTop = top
}

function revealScrollPane(pane: HTMLElement, doc: Document): void {
  if (pane === documentScroller(doc)) return
  const { top, bottom } = pane.getBoundingClientRect()
  const height = doc.defaultView?.innerHeight ?? 0
  const outside = top >= height || bottom <= 0
  const clipped = pane.clientHeight <= height && (top < 0 || bottom > height)
  if (outside || clipped) pane.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' })
}

function getViewportBounds(container: HTMLElement, doc: Document): { top: number; height: number } {
  const height = doc.defaultView?.innerHeight || doc.documentElement.clientHeight
  if (container === documentScroller(doc)) return { top: 0, height }
  const start = container.getBoundingClientRect().top + container.clientTop
  // The outer page may still be animating the pane into view. Its internal
  // scroll position is independent of where it sits in the window.
  if (start >= height || start + container.clientHeight <= 0) {
    return { top: start, height: Math.min(height, container.clientHeight) }
  }
  const top = Math.max(0, start)
  const bottom = Math.min(height, start + container.clientHeight)
  return { top, height: bottom - top }
}

function blockTargetRect(block: Block, container: HTMLElement): DOMRect {
  if (block.element === container ||
      block.element.querySelector('p, div, ul, ol, li, dl, details, blockquote, section, article, h1, h2, h3, h4, h5, h6')) {
    const runRect = createRangeForBlockSpan(block, 0, block.text.length)?.getBoundingClientRect?.()
    if (runRect && (runRect.width > 0 || runRect.height > 0)) {
      return runRect
    }
  }
  return block.element.getBoundingClientRect()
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
  private expectedScrollTop = 0
  private manualScrollUntil = 0
  private manualScrollDistance = 0
  private followOnNextSnapshot = false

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
    if (event instanceof WheelEvent && (event.ctrlKey || event.deltaY === 0)) return
    // A wheel can hit a sidebar or a scroll limit. Only disengage if the reading
    // pane actually moves independently of our animation during the gesture.
    const now = performance.now()
    if (now >= this.manualScrollUntil) this.manualScrollDistance = 0
    this.manualScrollUntil = now + 250
  }

  private scheduleLayout = (event: Event): void => {
    if (event.type === 'scroll' && this.container) {
      const top = this.container.scrollTop
      if (performance.now() < this.manualScrollUntil) {
        // Ignore residual trackpad motion, but count small deltas in a deliberate gesture.
        this.manualScrollDistance += top - this.expectedScrollTop
        if (Math.abs(this.manualScrollDistance) >= 32) {
          this.userScrolledAway = true
          this.cancelScrollAnimation()
        }
      }
      this.expectedScrollTop = top
    }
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
    if (!view || !this.container || this.container === documentScroller(this.doc)) {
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
    this.manualScrollUntil = 0
    this.followOnNextSnapshot = true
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
      const progress = Math.max(0, Math.min(1, (now - startTime) / durationMs))
      const nextTop = startScrollTop + (targetScrollTop - startScrollTop) * easeOutCubic(progress)
      setScrollPosition(container, this.doc, nextTop)
      this.expectedScrollTop = container.scrollTop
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
    const entering = block !== this.block
    if (entering) {
      this.clear()
      this.block = block
      this.container = findScrollContainer(block.element, this.doc)
      this.expectedScrollTop = this.container.scrollTop
      this.updateClip()
      this.layer.classList.toggle('dark', isDarkBackground(block.element))
      this.doc.documentElement.append(this.root.host)
      const view = this.doc.defaultView
      view?.addEventListener('wheel', this.manualScroll, { passive: true })
      view?.addEventListener('touchmove', this.manualScroll, { passive: true })
      view?.addEventListener('scroll', this.scheduleLayout, true)
      view?.addEventListener('resize', this.scheduleLayout)
    }
    if ((entering || this.followOnNextSnapshot) && this.container && !this.userScrolledAway) {
      revealScrollPane(this.container, this.doc)
      const current = !entering && this.word === word ? boxes(this.wordRange)[0] : undefined
      this.smoothScrollIfNeeded(current ?? blockTargetRect(block, this.container))
    }
    this.followOnNextSnapshot = false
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
    this.manualScrollUntil = 0
    this.followOnNextSnapshot = false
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
