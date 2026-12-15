const STYLE_ATTR = 'data-read2me-ui'
const ACTIVE_ATTR = 'data-read2me-active'
const HOVER_ATTR = 'data-read2me-hover'
const WORD_HIGHLIGHT_NAME = 'read2me-word'

const HIGHLIGHT_CSS = `
[${ACTIVE_ATTR}="true"] {
  background-color: rgba(59, 130, 246, 0.11) !important;
  outline: 1.5px solid rgba(59, 130, 246, 0.35) !important;
  outline-offset: 2px !important;
  border-radius: 4px !important;
  transition: background-color 120ms ease, outline-color 120ms ease;
}

::highlight(${WORD_HIGHLIGHT_NAME}) {
  background-color: rgba(37, 99, 235, 0.34);
  color: inherit;
}

[${HOVER_ATTR}="true"] {
  background-color: rgba(16, 185, 129, 0.12) !important;
  outline: 2px dashed rgba(16, 185, 129, 0.65) !important;
  outline-offset: 2px !important;
  border-radius: 4px !important;
  cursor: pointer !important;
}
`

type HighlightRegistryLike = {
  set(name: string, highlight: unknown): void
  delete(name: string): void
}

function getHighlightRegistry(): HighlightRegistryLike | null {
  if (typeof CSS === 'undefined') return null
  const cssWithHighlights = CSS as unknown as { highlights?: HighlightRegistryLike }
  if (!cssWithHighlights.highlights) return null
  const globalWithHighlight = globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }
  if (typeof globalWithHighlight.Highlight !== 'function') return null
  return cssWithHighlights.highlights
}

function findScrollContainer(el: HTMLElement, doc: Document): HTMLElement {
  const view = doc.defaultView
  let cur: HTMLElement | null = el.parentElement
  while (cur && cur !== doc.body && cur !== doc.documentElement) {
    if (view && typeof view.getComputedStyle === 'function') {
      const overflowY = view.getComputedStyle(cur).overflowY
      if (
        (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
        cur.scrollHeight > cur.clientHeight + 4
      ) {
        return cur
      }
    }
    cur = cur.parentElement
  }
  return (doc.scrollingElement as HTMLElement | null) ?? doc.documentElement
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

/**
 * Manages two-tier live highlighting (block wash + CSS Custom Highlight word chip),
 * Click-to-Read hover highlight, and custom rAF smooth scrolling that works on every site.
 */
export class PageHighlighter {
  private readonly doc: Document
  private activeEl: HTMLElement | null = null
  private hoverEl: HTMLElement | null = null
  private styleInjected = false

  private scrollAnimId: number | null = null
  private userScrolledAway = false
  private scrollListenersAttached = false

  constructor(doc: Document = document) {
    this.doc = doc
  }

  private ensureStyles(): void {
    if (this.styleInjected) return
    if (this.doc.querySelector(`style[${STYLE_ATTR}="highlight"]`)) {
      this.styleInjected = true
      return
    }
    const style = this.doc.createElement('style')
    style.setAttribute(STYLE_ATTR, 'highlight')
    style.textContent = HIGHLIGHT_CSS
    ;(this.doc.head ?? this.doc.documentElement).appendChild(style)
    this.styleInjected = true
  }

  private ensureManualScrollListeners(): void {
    if (this.scrollListenersAttached) return
    const view = this.doc.defaultView
    if (!view) return
    const onManualScroll = (): void => {
      this.userScrolledAway = true
      this.cancelScrollAnimation()
    }
    view.addEventListener('wheel', onManualScroll, { passive: true })
    view.addEventListener('touchmove', onManualScroll, { passive: true })
    this.scrollListenersAttached = true
  }

  private cancelScrollAnimation(): void {
    if (this.scrollAnimId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.scrollAnimId)
    }
    this.scrollAnimId = null
  }

  /** Re-enable smooth follow-scrolling (e.g. when starting playback or clicking a block). */
  resetAutoScroll(): void {
    this.userScrolledAway = false
  }

  /** Smoothly scroll the nearest scroll container so `rect` sits comfortably in the reading band. */
  private smoothScrollIfNeeded(anchorEl: HTMLElement, targetRect: DOMRect): void {
    if (this.userScrolledAway) return
    if (targetRect.width === 0 && targetRect.height === 0) return

    const container = findScrollContainer(anchorEl, this.doc)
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

    this.cancelScrollAnimation()
    if (typeof requestAnimationFrame !== 'function' || typeof performance === 'undefined') {
      container.scrollTop = targetScrollTop
      return
    }

    const durationMs = 340
    const startTime = performance.now()
    const step = (now: number): void => {
      if (this.userScrolledAway) {
        this.scrollAnimId = null
        return
      }
      const progress = Math.min(1, (now - startTime) / durationMs)
      container.scrollTop = startScrollTop + (targetScrollTop - startScrollTop) * easeOutCubic(progress)
      if (progress < 1) {
        this.scrollAnimId = requestAnimationFrame(step)
      } else {
        this.scrollAnimId = null
      }
    }

    this.scrollAnimId = requestAnimationFrame(step)
  }

  setActive(el: HTMLElement | null): void {
    if (this.activeEl === el) return
    if (this.activeEl) {
      this.activeEl.removeAttribute(ACTIVE_ATTR)
    }
    this.activeEl = el
    if (!el) {
      this.setActiveWord(null)
      return
    }
    this.ensureStyles()
    this.ensureManualScrollListeners()
    el.setAttribute(ACTIVE_ATTR, 'true')
    if (typeof el.getBoundingClientRect === 'function') {
      this.smoothScrollIfNeeded(el, el.getBoundingClientRect())
    }
  }

  /** Highlight the currently spoken word via Chrome's CSS Custom Highlight API (zero DOM mutation). */
  setActiveWord(range: Range | null): void {
    const registry = getHighlightRegistry()
    if (!registry) return

    if (!range) {
      registry.delete(WORD_HIGHLIGHT_NAME)
      return
    }

    this.ensureStyles()
    const HighlightCtor = (
      globalThis as unknown as { Highlight: new (...ranges: Range[]) => unknown }
    ).Highlight
    registry.set(WORD_HIGHLIGHT_NAME, new HighlightCtor(range))

    if (this.activeEl && typeof range.getBoundingClientRect === 'function') {
      this.smoothScrollIfNeeded(this.activeEl, range.getBoundingClientRect())
    }
  }

  setHover(el: HTMLElement | null): void {
    if (this.hoverEl === el) return
    if (this.hoverEl) {
      this.hoverEl.removeAttribute(HOVER_ATTR)
    }
    this.hoverEl = el
    if (el) {
      this.ensureStyles()
      el.setAttribute(HOVER_ATTR, 'true')
    }
  }

  clear(): void {
    this.cancelScrollAnimation()
    this.setActive(null)
    this.setActiveWord(null)
    this.setHover(null)
  }
}
