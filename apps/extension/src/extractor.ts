export type CharLocation = {
  node: Text
  offset: number
}

export type Block = {
  id: string
  element: HTMLElement
  text: string
  /** Maps each character index in `text` back to its live DOM Text node and offset. */
  charLocations: Array<CharLocation | null>
}

/** Tags whose entire subtree is never spoken. */
const EXCLUDED_SUBTREE_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'IFRAME',
  'CANVAS',
  'SVG',
  'IMG',
  'PICTURE',
  'VIDEO',
  'AUDIO',
  'SOURCE',
  'TRACK',
  'OBJECT',
  'EMBED',
  'MAP',
  'MATH',
  'NAV',
  'FOOTER',
  'ASIDE',
  'FORM',
  'BUTTON',
  'INPUT',
  'SELECT',
  'TEXTAREA',
  'OPTION',
  'DIALOG',
  'MENU',
  'PRE',
  'TABLE',
  'FIGURE',
  'FIGCAPTION',
  // Skip all unordered lists (<ul>) for now; ordered lists (<ol>) remain readable.
  'UL',
])

const EXCLUDED_ROLES = new Set([
  'navigation',
  'banner',
  'contentinfo',
  'complementary',
  'search',
  'menu',
  'menubar',
  'toolbar',
  'dialog',
  'alertdialog',
  'status',
])

const BLOCK_SELECTOR = 'h1, h2, h3, h4, h5, h6, p, li, blockquote, div'
const NESTED_BLOCK_SELECTOR =
  'div, p, h1, h2, h3, h4, h5, h6, ul, ol, li, blockquote, section, article, main, aside, nav, header, footer, pre, table, figure, form'

const NEGATIVE_HINT_RE =
  /(^|[\s_-])(nav|navbar|sidebar|side-bar|aside|footer|header|masthead|breadcrumb|breadcrumbs|menu|comment|comments|cookie|consent|banner|modal|popup|popover|related|recommend|recommended|share|social|toc|table-of-contents|promo|advert|ads|ad-slot|sponsor|newsletter|subscribe|signup|sign-up|paywall|sr-only|visually-hidden|screen-reader)([\s_-]|$)/i

const LEAF_DIV_META_HINT_RE =
  /(^|[\s_-])(byline|meta|metadata|author|date|time|timestamp|tag|tags|badge|pill|chip|caption|credit|read-time|reading-time|label|count|stats|kicker|eyebrow|category|categories|breadcrumb)([\s_-]|$)/i

const HEADING_HINT_RE = /(^|[\s_-])(title|headline|heading|hero-title|post-title|article-title)([\s_-]|$)/i

const POSITIVE_HINT_RE =
  /(^|[\s_-])(article|post|entry|content|story|markdown|prose|main|body-content|article-body|post-content|entry-content)([\s_-]|$)/i

const READ2ME_ATTRS = ['data-read2me-ui', 'data-read2me-notice'] as const

const RAW_URL_RE = /\bhttps?:\/\/\S+|\bwww\.\S+/gi
const CITATION_BRACKET_RE = /\[\s*(?:\d+|citation needed|edit|note \d+)\s*\]/gi
const FOOTNOTE_SUP_RE = /^[\s[\]()*\d†‡§a-z]{1,6}$/i

type RawChar = {
  ch: string
  loc: CharLocation | null
}

function isRead2MeElement(el: Element): boolean {
  return READ2ME_ATTRS.some((attr) => el.hasAttribute(attr))
}

function isHiddenElement(el: Element): boolean {
  if (el.hasAttribute('hidden')) return true
  if (el.getAttribute('aria-hidden') === 'true') return true
  if (isRead2MeElement(el)) return true

  const className = typeof el.className === 'string' ? el.className : ''
  if (/(^|\s)(sr-only|visually-hidden|screen-reader-text)(\s|$)/i.test(className)) {
    return true
  }

  const view = el.ownerDocument?.defaultView
  if (view && typeof view.getComputedStyle === 'function') {
    const style = view.getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') {
      return true
    }
  }
  return false
}

function getHintString(el: Element): string {
  const id = el.id || ''
  const cls = typeof el.className === 'string' ? el.className : ''
  return `${id} ${cls}`.trim()
}

function isExcludedContainer(el: Element, rootBoundary: Element): boolean {
  if (el === rootBoundary) return false
  if (EXCLUDED_SUBTREE_TAGS.has(el.tagName)) return true
  // Exclude site-level <header> banners, but allow an <article>'s own <header> (which often wraps <h1>).
  if (el.tagName === 'HEADER' && !el.closest('article')) return true

  const role = el.getAttribute('role')?.toLowerCase()
  if (role && EXCLUDED_ROLES.has(role)) return true

  if (isHiddenElement(el)) return true

  const tag = el.tagName
  if (tag !== 'BODY' && tag !== 'HTML' && tag !== 'MAIN' && tag !== 'ARTICLE') {
    const hints = getHintString(el)
    if (hints && NEGATIVE_HINT_RE.test(hints) && !POSITIVE_HINT_RE.test(hints)) {
      return true
    }
  }

  return false
}

function hasExcludedAncestor(el: Element, rootBoundary: Element): boolean {
  let cur: Element | null = el
  while (cur && cur !== rootBoundary) {
    if (isExcludedContainer(cur, rootBoundary)) return true
    cur = cur.parentElement
  }
  return false
}

function isStandaloneCodeBlock(el: Element): boolean {
  if (el.tagName !== 'CODE') return false
  const text = el.textContent ?? ''
  if (text.includes('\n') && text.trim().length > 60) return true
  const view = el.ownerDocument?.defaultView
  if (view && typeof view.getComputedStyle === 'function') {
    if (view.getComputedStyle(el).display === 'block') return true
  }
  return false
}

function isFootnoteSup(el: Element): boolean {
  if (el.tagName !== 'SUP') return false
  const text = (el.textContent ?? '').trim()
  if (!text) return true
  return FOOTNOTE_SUP_RE.test(text)
}

function collectRawChars(node: Node, out: RawChar[]): void {
  if (node.nodeType === 3) {
    const textNode = node as Text
    const value = textNode.nodeValue
    if (value) {
      for (let i = 0; i < value.length; i++) {
        out.push({ ch: value[i]!, loc: { node: textNode, offset: i } })
      }
    }
    return
  }

  if (node.nodeType !== 1) return
  const el = node as Element

  if (EXCLUDED_SUBTREE_TAGS.has(el.tagName)) return
  if (isHiddenElement(el)) return
  if (isStandaloneCodeBlock(el)) return
  if (isFootnoteSup(el)) return

  if (el.tagName === 'BR') {
    out.push({ ch: ' ', loc: null })
    return
  }

  for (const child of Array.from(el.childNodes)) {
    collectRawChars(child, out)
  }
}

function stripPatternRanges(raw: RawChar[], pattern: RegExp): RawChar[] {
  const joined = raw.map((c) => c.ch).join('')
  const removeFlags = new Uint8Array(raw.length)
  const insertSpaceAt = new Set<number>()

  const re = new RegExp(pattern.source, pattern.flags)
  let match: RegExpExecArray | null
  while ((match = re.exec(joined)) !== null) {
    if (match[0].length === 0) {
      re.lastIndex += 1
      continue
    }
    const start = match.index
    const end = start + match[0].length
    insertSpaceAt.add(start)
    for (let i = start; i < end; i++) {
      removeFlags[i] = 1
    }
  }

  const out: RawChar[] = []
  for (let i = 0; i < raw.length; i++) {
    if (insertSpaceAt.has(i)) {
      out.push({ ch: ' ', loc: null })
    }
    if (!removeFlags[i]) {
      out.push(raw[i]!)
    }
  }
  return out
}

/** Extract clean, TTS-ready text AND a per-character map back to live DOM Text nodes. */
export function extractElementTextWithMap(el: Element): {
  text: string
  charLocations: Array<CharLocation | null>
} {
  const raw: RawChar[] = []
  collectRawChars(el, raw)
  if (raw.length === 0) return { text: '', charLocations: [] }

  const withoutUrls = stripPatternRanges(raw, RAW_URL_RE)
  const withoutCitations = stripPatternRanges(withoutUrls, CITATION_BRACKET_RE)

  // Collapse whitespace runs into a single space, trim ends, and drop spaces before punctuation.
  const collapsed: RawChar[] = []
  let prevWasSpace = true

  for (const item of withoutCitations) {
    if (/\s/.test(item.ch)) {
      if (!prevWasSpace) {
        collapsed.push({ ch: ' ', loc: item.loc })
        prevWasSpace = true
      }
      continue
    }

    if (/^[,.;:!?]$/.test(item.ch) && collapsed.length > 0 && collapsed[collapsed.length - 1]!.ch === ' ') {
      collapsed.pop()
    }

    collapsed.push(item)
    prevWasSpace = false
  }

  while (collapsed.length > 0 && collapsed[collapsed.length - 1]!.ch === ' ') {
    collapsed.pop()
  }

  return {
    text: collapsed.map((c) => c.ch).join(''),
    charLocations: collapsed.map((c) => c.loc),
  }
}

/** Extract clean, TTS-ready text from a single DOM block element. */
export function extractElementText(el: Element): string {
  return extractElementTextWithMap(el).text
}

/** Clean spoken text extracted from a raw string. */
export function cleanSpokenText(raw: string): string {
  return raw
    .replace(RAW_URL_RE, ' ')
    .replace(CITATION_BRACKET_RE, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

function linkTextLength(el: Element): number {
  let len = 0
  for (const link of Array.from(el.querySelectorAll('a'))) {
    if (isHiddenElement(link)) continue
    len += (link.textContent ?? '').trim().length
  }
  return len
}

function hasReadableWords(text: string): boolean {
  return /[A-Za-z0-9]/.test(text)
}

function isHeadingStyledDiv(el: HTMLElement): boolean {
  if (el.getAttribute('role')?.toLowerCase() === 'heading') return true

  const hints = getHintString(el)
  if (hints && HEADING_HINT_RE.test(hints) && !LEAF_DIV_META_HINT_RE.test(hints)) {
    return true
  }

  const view = el.ownerDocument?.defaultView
  if (view && typeof view.getComputedStyle === 'function') {
    const style = view.getComputedStyle(el)
    const fontSize = Number.parseFloat(style.fontSize)
    const fontWeight = style.fontWeight === 'bold' ? 700 : Number.parseInt(style.fontWeight, 10)
    if (!Number.isNaN(fontSize)) {
      if (fontSize >= 20) return true
      if (fontSize >= 18 && !Number.isNaN(fontWeight) && fontWeight >= 600) return true
    }
  }

  return false
}

function isReadableLeafDiv(el: HTMLElement): boolean {
  if (el.tagName !== 'DIV') return false
  // Must be a leaf text div — no nested block-level elements.
  if (el.querySelector(NESTED_BLOCK_SELECTOR) !== null) return false

  const headingLike = isHeadingStyledDiv(el)
  const hints = getHintString(el)
  if (!headingLike && hints && LEAF_DIV_META_HINT_RE.test(hints)) {
    return false
  }

  const text = extractElementText(el)
  if (!text || !hasReadableWords(text)) return false

  if (headingLike) {
    return text.length >= 2 && text.length <= 240
  }

  // Prose-like leaf div: require substantial multi-word content and low link density.
  const wordCount = text.split(/\s+/).length
  if (text.length < 40 || wordCount < 5) return false
  const linkRatio = linkTextLength(el) / Math.max(1, text.length)
  return linkRatio <= 0.5
}

function scoreContainer(container: HTMLElement, body: HTMLElement): number {
  if (container !== body && isExcludedContainer(container, body)) return -1

  const candidates = Array.from(container.querySelectorAll('p, blockquote, li, div'))
  let proseLength = 0
  let paragraphCount = 0

  for (const node of candidates) {
    if (!(node instanceof HTMLElement)) continue
    if (hasExcludedAncestor(node, container)) continue
    if (node.tagName === 'DIV' && !isReadableLeafDiv(node)) continue
    const text = extractElementText(node)
    if (text.length < 25) continue
    proseLength += text.length
    if (node.tagName === 'P' || node.tagName === 'DIV') paragraphCount += 1
  }

  if (proseLength < 80) return 0

  const totalText = Math.max(1, (container.textContent ?? '').trim().length)
  const linkRatio = Math.min(1, linkTextLength(container) / totalText)
  if (linkRatio > 0.55) return proseLength * 0.1

  let score = proseLength * (1 - linkRatio * 0.7) + paragraphCount * 40

  if (container.tagName === 'ARTICLE') score *= 1.35
  else if (container.tagName === 'MAIN' || container.getAttribute('role') === 'main') {
    score *= 1.25
  }

  const hints = getHintString(container)
  if (hints) {
    if (POSITIVE_HINT_RE.test(hints)) score *= 1.15
    if (NEGATIVE_HINT_RE.test(hints) && !POSITIVE_HINT_RE.test(hints)) score *= 0.2
  }

  return score
}

/**
 * Locate the Main Content Container on the live page without mutating the DOM.
 * Prefers semantic `<article>` / `<main>` or the highest-scoring prose container,
 * falling back to `document.body` on minimal pages.
 */
export function findMainContentContainer(doc: Document): HTMLElement {
  const body = doc.body
  if (!body) return doc.documentElement

  const candidates = new Set<HTMLElement>()
  for (const el of Array.from(doc.querySelectorAll('article, main, [role="main"]'))) {
    if (el instanceof HTMLElement && !isHiddenElement(el)) {
      candidates.add(el)
    }
  }

  // Also consider direct parent containers of substantial paragraphs or prose divs.
  for (const node of Array.from(body.querySelectorAll('p, div'))) {
    if (!(node instanceof HTMLElement)) continue
    if (hasExcludedAncestor(node, body)) continue
    if (node.tagName === 'DIV' && !isReadableLeafDiv(node)) continue
    if ((node.textContent ?? '').trim().length < 40) continue
    const parent = node.parentElement
    if (parent && parent !== body && !hasExcludedAncestor(parent, body)) {
      candidates.add(parent)
    }
  }

  let bestEl: HTMLElement = body
  let bestScore = scoreContainer(body, body) * 0.85

  for (const candidate of candidates) {
    const score = scoreContainer(candidate, body)
    if (score > bestScore) {
      bestScore = score
      bestEl = candidate
    }
  }

  // If a tighter `<article>` inside `<main>` holds almost all the same prose, prefer `<article>`.
  if (bestEl.tagName !== 'ARTICLE') {
    const nestedArticles = Array.from(bestEl.querySelectorAll('article')).filter(
      (el): el is HTMLElement => el instanceof HTMLElement && !hasExcludedAncestor(el, bestEl),
    )
    if (nestedArticles.length === 1) {
      const article = nestedArticles[0]!
      const articleScore = scoreContainer(article, body)
      if (articleScore >= bestScore * 0.75) {
        bestEl = article
      }
    }
  }

  return bestEl
}

/** Find a standalone page title (`<h1>` or heading-styled leaf `<div>`) sitting just before `<article>` inside `<main>`. */
function findLeadingTitleBeforeContainer(container: HTMLElement): HTMLElement | null {
  const main = container.closest('main, [role="main"]')
  if (!main || main === container) return null

  // If the container already begins with an <h1> or heading div, don't duplicate.
  if (container.querySelector('h1')) return null

  const headings = Array.from(main.querySelectorAll('h1, div')).filter(
    (el): el is HTMLElement => {
      if (!(el instanceof HTMLElement)) return false
      if (container.contains(el)) return false
      if (hasExcludedAncestor(el, main)) return false
      // Must appear before `container` in document order.
      if ((el.compareDocumentPosition(container) & Node.DOCUMENT_POSITION_FOLLOWING) === 0) {
        return false
      }
      if (el.tagName === 'H1') return true
      return isHeadingStyledDiv(el) && el.querySelector(NESTED_BLOCK_SELECTOR) === null
    },
  )

  for (const h of headings) {
    const text = extractElementText(h)
    if (text && hasReadableWords(text)) return h
  }
  return null
}

/**
 * Extract the ordered list of readable Blocks from the live page's Main Content Container.
 * Includes readable leaf `<div>`s (prose or div-based titles) and `<ol>` items,
 * and skips `<ul>`, images, SVGs, navs, sidebars, footers, figures, `<pre>` code blocks, and `<table>`s.
 */
export function extractBlocks(doc: Document): Block[] {
  const container = findMainContentContainer(doc)
  const rawCandidates = Array.from(container.querySelectorAll(BLOCK_SELECTOR)).filter(
    (el): el is HTMLElement => el instanceof HTMLElement,
  )

  const eligible = rawCandidates.filter((el) => {
    if (hasExcludedAncestor(el, container)) return false
    if (el.tagName === 'DIV') return isReadableLeafDiv(el)
    return true
  })

  // Avoid double-reading wrapper blocks (e.g., <blockquote> or <li> containing <p> children).
  const eligibleSet = new Set<HTMLElement>(eligible)
  const leafBlocks = eligible.filter((el) => {
    for (const descendant of Array.from(el.querySelectorAll(BLOCK_SELECTOR))) {
      if (descendant instanceof HTMLElement && eligibleSet.has(descendant)) {
        return false
      }
    }
    return true
  })

  const leadingTitle = findLeadingTitleBeforeContainer(container)
  const orderedElements = leadingTitle ? [leadingTitle, ...leafBlocks] : leafBlocks

  const blocks: Block[] = []
  let index = 0

  for (const el of orderedElements) {
    const { text, charLocations } = extractElementTextWithMap(el)
    if (!text || !hasReadableWords(text)) continue
    blocks.push({
      id: `block-${index}`,
      element: el,
      text,
      charLocations,
    })
    index += 1
  }

  return blocks
}

/** Build a live DOM Range covering `[charStart, charEnd)` in `block.text` without mutating the DOM. */
export function createRangeForBlockSpan(
  block: Block,
  charStart: number,
  charEnd: number,
): Range | null {
  if (charStart < 0 || charEnd <= charStart || block.charLocations.length === 0) {
    return null
  }
  const clampedStart = Math.max(0, Math.min(charStart, block.charLocations.length - 1))
  const clampedEnd = Math.max(clampedStart + 1, Math.min(charEnd, block.charLocations.length))

  let first: CharLocation | null = null
  let last: CharLocation | null = null
  for (let i = clampedStart; i < clampedEnd; i++) {
    const loc = block.charLocations[i] ?? null
    if (!loc) continue
    if (!first) first = loc
    last = loc
  }

  if (!first || !last) return null
  if (!first.node.isConnected || !last.node.isConnected) return null

  const doc = block.element.ownerDocument
  const range = doc.createRange()
  try {
    range.setStart(first.node, first.offset)
    range.setEnd(last.node, Math.min(last.offset + 1, last.node.length))
    return range
  } catch {
    return null
  }
}

/** Resolve any DOM event target inside a Block back to its index in `blocks` (or -1). */
export function findBlockIndexForElement(blocks: Block[], target: EventTarget | null): number {
  if (!(target instanceof Node)) return -1
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!
    if (block.element === target || block.element.contains(target)) {
      return i
    }
  }
  return -1
}

export function isReadableArticle(blocks: Pick<Block, 'text'>[]): boolean {
  if (blocks.length < 3) return false
  let words = 0
  for (const block of blocks) {
    words += block.text.match(/\S+/g)?.length ?? 0
    if (words >= 180) return true
  }
  return false
}
