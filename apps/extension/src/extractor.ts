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

/** Tags whose subtrees are never speakable prose (matched by lowercase `localName`). */
const NON_CONTENT_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'iframe',
  'canvas',
  'svg',
  'img',
  'picture',
  'video',
  'audio',
  'source',
  'track',
  'object',
  'embed',
  'map',
  'math',
  'input',
  'select',
  'textarea',
  'option',
  'dialog',
  'menu',
])

/** Page-chrome landmark tags whose subtrees are always excluded. */
const LANDMARK_CHROME_TAGS = new Set(['nav', 'footer', 'aside'])

/** Structured or non-narrative article tags intentionally skipped for TTS. */
const NON_SPOKEN_PROSE_TAGS = new Set(['pre', 'table', 'figcaption'])

const EXCLUDED_ROLES = new Set([
  'navigation',
  'banner',
  'contentinfo',
  'complementary',
  'search',
  'menu',
  'menubar',
  'toolbar',
  'tablist',
  'dialog',
  'alertdialog',
  'status',
])

/** Tier 1 semantic blocks trusted at any length without prose-length gating. */
const TIER1_SEMANTIC_TAGS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'li',
  'blockquote',
  'summary',
  'dt',
  'dd',
])

const TIER1_SEMANTIC_ROLES = new Set(['heading', 'paragraph', 'listitem'])

/** Atomic heading-like Tier 1 tags whose inner wrappers stay in one cohesive block. */
const ATOMIC_HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'summary', 'dt'])

/** Standard HTML block-level tags used as a fallback when `getComputedStyle().display` is empty (e.g. happy-dom). */
const HTML_BLOCK_FALLBACK_TAGS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'dd',
  'details',
  'dialog',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hgroup',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'search',
  'section',
  'summary',
  'table',
  'ul',
])

const BLOCK_DISPLAYS = new Set([
  'block',
  'list-item',
  'flex',
  'grid',
  'flow-root',
  'table-caption',
])

/** Containers that should not be promoted as standalone Main Content Containers over their surrounding article. */
const NON_CANDIDATE_CONTAINERS = new Set(['body', 'html', 'ul', 'ol', 'dl', 'details', 'blockquote', 'figure'])

const LAYOUT_MODIFIER_RE =
  /(^|[\s_-])(has|with|no|without|show|hide)[-_](sidebar|side-bar|nav|navbar|header|footer|menu|banner|aside|toc|comments?)([\s_-]|$)/gi

const NEGATIVE_HINT_RE =
  /(^|[\s_-])(nav|navbar|sidebar|side-bar|aside|footer|header|masthead|breadcrumb|breadcrumbs|menu|comment|comments|cookie|consent|banner|modal|popup|popover|related|recommend|recommended|share|social|toc|table-of-contents|promo|advert|ads|ad-slot|sponsor|newsletter|subscribe|signup|sign-up|paywall|sr-only|visually-hidden|screen-reader)([\s_-]|$)/i

const LIST_CHROME_HINT_RE =
  /(^|[\s_-])(tags?|tag-list|categories|category-list|pagination|pager|tabs?|tablist|pills?|chips?|badges?|actions?|links?|social|share|meta|byline|author|toc|breadcrumb|breadcrumbs)([\s_-]|$)/i

const LEAF_META_HINT_RE =
  /(^|[\s_-])(byline|meta|metadata|author|date|time|timestamp|tag|tags|badge|pill|chip|caption|credit|read-time|reading-time|label|count|stats|kicker|eyebrow|category|categories|breadcrumb)([\s_-]|$)/i

const HEADING_HINT_RE = /(^|[\s_-])(title|headline|heading|hero-title|post-title|article-title)([\s_-]|$)/i

const POSITIVE_HINT_RE =
  /(^|[\s_-])(article|post|entry|content|story|markdown|prose|main|body-content|article-body|post-content|entry-content)([\s_-]|$)/i

const SR_ONLY_CLASS_RE = /(^|\s)(sr-only|visually-hidden|screen-reader-text)(\s|$)/i

const READ2ME_ATTRS = ['data-read2me-ui', 'data-read2me-notice'] as const

const RAW_URL_RE = /\bhttps?:\/\/\S+|\bwww\.\S+/gi
const CITATION_BRACKET_RE = /\[\s*(?:\d+|citation needed|edit|note \d+)\s*\]/gi
const FOOTNOTE_SUP_RE = /^[\s[\]()*\d†‡§a-z]{1,6}$/i

type RawChar = {
  ch: string
  loc: CharLocation | null
}

type RunToken = { kind: 'text'; node: Text } | { kind: 'space' }

type ElementStyleInfo = {
  display: string
  fontSize: number
  fontWeight: number
  hidden: boolean
  isBlock: boolean
  isContents: boolean
}

type ExtractionContext = {
  styleCache: Map<Element, ElementStyleInfo>
  collapsedControlIds: Set<string>
  ulDecisionCache: Map<Element, boolean>
}

type CollectedRun = {
  owner: HTMLElement
  tokens: RunToken[]
  text: string
  linkChars: number
  isHeading: boolean
  isParagraphLike: boolean
}

type ContainerStats = {
  proseLength: number
  paragraphCount: number
  visibleTextChars: number
  visibleLinkChars: number
}

function tagOf(el: Element): string {
  return (el.localName || el.tagName).toLowerCase()
}

function roleOf(el: Element): string {
  return el.getAttribute('role')?.trim().toLowerCase() ?? ''
}

function isRead2MeElement(el: Element): boolean {
  return READ2ME_ATTRS.some((attr) => el.hasAttribute(attr))
}

function getHintString(el: Element, includeId = true): string {
  const id = includeId ? el.id || '' : ''
  const cls = typeof el.className === 'string' ? el.className : ''
  return `${id} ${cls}`.trim()
}

function matchesNegativeHint(hints: string): boolean {
  if (!hints) return false
  const cleaned = hints.replace(LAYOUT_MODIFIER_RE, ' ')
  return NEGATIVE_HINT_RE.test(cleaned) && !POSITIVE_HINT_RE.test(hints)
}

function isSemanticRootElement(el: Element): boolean {
  const tag = tagOf(el)
  return tag === 'article' || tag === 'main' || roleOf(el) === 'main'
}

function isTier1Semantic(el: Element): boolean {
  return TIER1_SEMANTIC_TAGS.has(tagOf(el)) || TIER1_SEMANTIC_ROLES.has(roleOf(el))
}

function isAtomicHeading(el: Element): boolean {
  return ATOMIC_HEADING_TAGS.has(tagOf(el)) || roleOf(el) === 'heading'
}

function isClosedDetailsHiddenChild(el: Element): boolean {
  const parent = el.parentElement
  if (!parent || tagOf(parent) !== 'details' || parent.hasAttribute('open')) return false
  if (tagOf(el) !== 'summary') return true
  // Per HTML spec, only the first direct <summary> child is shown when <details> is closed.
  for (const child of Array.from(parent.children)) {
    if (tagOf(child) === 'summary') {
      return child !== el
    }
  }
  return true
}

function createExtractionContext(doc?: Document | null): ExtractionContext {
  const collapsedControlIds = new Set<string>()
  if (doc) {
    for (const ctrl of Array.from(doc.querySelectorAll('[aria-expanded="false"][aria-controls]'))) {
      const ids = (ctrl.getAttribute('aria-controls') ?? '').trim().split(/\s+/)
      for (const id of ids) {
        if (id) collapsedControlIds.add(id)
      }
    }
  }
  return {
    styleCache: new Map(),
    collapsedControlIds,
    ulDecisionCache: new Map(),
  }
}

function getElementStyleInfo(el: Element, ctx: ExtractionContext): ElementStyleInfo {
  const cached = ctx.styleCache.get(el)
  if (cached) return cached

  const tag = tagOf(el)
  const className = typeof el.className === 'string' ? el.className : ''
  const attrHidden =
    el.hasAttribute('hidden') ||
    el.getAttribute('aria-hidden') === 'true' ||
    isRead2MeElement(el) ||
    SR_ONLY_CLASS_RE.test(className) ||
    isClosedDetailsHiddenChild(el) ||
    (Boolean(el.id) && ctx.collapsedControlIds.has(el.id))

  if (attrHidden) {
    const info: ElementStyleInfo = {
      display: 'none',
      fontSize: Number.NaN,
      fontWeight: Number.NaN,
      hidden: true,
      isBlock: false,
      isContents: false,
    }
    ctx.styleCache.set(el, info)
    return info
  }

  let display = ''
  let visibility = ''
  let contentVisibility = ''
  let fontSize = Number.NaN
  let fontWeight = Number.NaN

  const view = el.ownerDocument?.defaultView
  if (view && typeof view.getComputedStyle === 'function') {
    const style = view.getComputedStyle(el)
    display = style.display || ''
    visibility = style.visibility || ''
    contentVisibility =
      typeof style.getPropertyValue === 'function'
        ? style.getPropertyValue('content-visibility')
        : ''
    fontSize = Number.parseFloat(style.fontSize)
    fontWeight = style.fontWeight === 'bold' ? 700 : Number.parseInt(style.fontWeight, 10)
  }

  const isContents = display === 'contents'
  let hidden = display === 'none' || visibility === 'hidden' || contentVisibility === 'hidden'

  if (
    !hidden &&
    !isContents &&
    typeof (el as Element & { checkVisibility?: () => boolean }).checkVisibility === 'function'
  ) {
    try {
      if (!(el as Element & { checkVisibility: () => boolean }).checkVisibility()) {
        hidden = true
      }
    } catch {
      // Ignore environments with partial checkVisibility support.
    }
  }

  const isBlock =
    !hidden &&
    !isContents &&
    (isTier1Semantic(el) ||
      (display ? BLOCK_DISPLAYS.has(display) : HTML_BLOCK_FALLBACK_TAGS.has(tag)))

  const info: ElementStyleInfo = {
    display,
    fontSize,
    fontWeight,
    hidden,
    isBlock,
    isContents,
  }
  ctx.styleCache.set(el, info)
  return info
}

function isStandaloneCodeBlock(el: Element, ctx: ExtractionContext): boolean {
  if (tagOf(el) !== 'code') return false
  const text = el.textContent ?? ''
  if (text.includes('\n') && text.trim().length > 60) return true
  return getElementStyleInfo(el, ctx).display === 'block'
}

function isFootnoteSup(el: Element): boolean {
  if (tagOf(el) !== 'sup') return false
  const text = (el.textContent ?? '').trim()
  if (!text) return true
  return FOOTNOTE_SUP_RE.test(text)
}

function isAllowedHeadingButton(el: Element, insideAtomicHeading: boolean): boolean {
  if (!insideAtomicHeading) return false
  if (el.hasAttribute('aria-expanded')) return true
  const heading = el.closest('h1, h2, h3, h4, h5, h6, summary, [role="heading"]')
  if (!heading) return false
  // Allow button when it carries the heading's text (WAI-ARIA accordion pattern) rather than an auxiliary button.
  for (const child of Array.from(heading.childNodes)) {
    if (child.nodeType === 3 && (child.nodeValue ?? '').trim().length > 0) {
      return false
    }
  }
  return true
}

function isHardExcludedElement(
  el: Element,
  ctx: ExtractionContext,
  options?: { allowForm?: boolean; allowHeadingButton?: boolean },
): boolean {
  const tag = tagOf(el)
  if (NON_CONTENT_TAGS.has(tag)) return true
  if (tag === 'button' && !options?.allowHeadingButton) return true
  if (tag === 'form' && !options?.allowForm) return true
  if (LANDMARK_CHROME_TAGS.has(tag)) return true
  if (NON_SPOKEN_PROSE_TAGS.has(tag)) return true
  if (tag === 'header' && !el.closest('article, main, [role="main"], section')) return true

  const role = roleOf(el)
  if (role && EXCLUDED_ROLES.has(role)) return true

  if (getElementStyleInfo(el, ctx).hidden) return true
  return false
}

function isSoftExcludedElement(el: Element): boolean {
  const tag = tagOf(el)
  if (tag === 'body' || tag === 'html' || isSemanticRootElement(el)) return false
  if (isTier1Semantic(el)) return false
  // For <section>, ignore auto-generated heading anchor IDs like id="related-work".
  const hints = getHintString(el, tag !== 'section')
  return matchesNegativeHint(hints)
}

function isNonProseList(ul: Element, ctx: ExtractionContext): boolean {
  const cached = ctx.ulDecisionCache.get(ul)
  if (cached !== undefined) return cached

  const hints = getHintString(ul)
  if (hints && !POSITIVE_HINT_RE.test(hints) && (matchesNegativeHint(hints) || LIST_CHROME_HINT_RE.test(hints))) {
    ctx.ulDecisionCache.set(ul, true)
    return true
  }

  const directItems = Array.from(ul.children).filter((child) => tagOf(child) === 'li')
  if (directItems.length === 0) {
    ctx.ulDecisionCache.set(ul, true)
    return true
  }

  let nonEmptyItems = 0
  let linkHeavyItems = 0

  for (const li of directItems) {
    if (getElementStyleInfo(li, ctx).hidden) continue
    let itemChars = 0
    let itemLinkChars = 0

    const scanItem = (node: Node, inLink: boolean): void => {
      if (node.nodeType === 3) {
        const len = (node.nodeValue ?? '').trim().length
        if (len > 0) {
          itemChars += len
          if (inLink) itemLinkChars += len
        }
        return
      }
      if (node.nodeType !== 1) return
      const child = node as Element
      const childTag = tagOf(child)
      if (childTag === 'ul' || childTag === 'ol') return
      if (isHardExcludedElement(child, ctx)) return
      if (isStandaloneCodeBlock(child, ctx) || isFootnoteSup(child)) return
      const nextLink = inLink || childTag === 'a'
      for (const grand of Array.from(child.childNodes)) {
        scanItem(grand, nextLink)
      }
    }

    for (const child of Array.from(li.childNodes)) {
      scanItem(child, false)
    }

    if (itemChars === 0) continue
    nonEmptyItems += 1
    const nonLinkChars = itemChars - itemLinkChars
    if (itemLinkChars / itemChars >= 0.65 && nonLinkChars < 15) {
      linkHeavyItems += 1
    }
  }

  const skip = nonEmptyItems === 0 || linkHeavyItems / nonEmptyItems >= 0.7
  ctx.ulDecisionCache.set(ul, skip)
  return skip
}

function collectRawChars(
  node: Node,
  out: RawChar[],
  ctx: ExtractionContext,
  insideAtomicHeading = false,
): void {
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
  const tag = tagOf(el)

  if (tag === 'br') {
    out.push({ ch: ' ', loc: null })
    return
  }

  if (
    isHardExcludedElement(el, ctx, {
      allowHeadingButton: isAllowedHeadingButton(el, insideAtomicHeading),
    })
  ) {
    return
  }
  if (tag === 'figure' && !el.querySelector('blockquote')) return
  if (tag === 'ul' && isNonProseList(el, ctx)) return
  if (isStandaloneCodeBlock(el, ctx)) return
  if (isFootnoteSup(el)) return

  const info = getElementStyleInfo(el, ctx)
  const insertBreak = info.isBlock && out.length > 0
  if (insertBreak) out.push({ ch: ' ', loc: null })

  const nextAtomic = insideAtomicHeading || isAtomicHeading(el)
  for (const child of Array.from(el.childNodes)) {
    collectRawChars(child, out, ctx, nextAtomic)
  }

  if (insertBreak) out.push({ ch: ' ', loc: null })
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

function finalizeRawChars(raw: RawChar[]): {
  text: string
  charLocations: Array<CharLocation | null>
} {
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

function materializeRunTokens(tokens: RunToken[]): {
  text: string
  charLocations: Array<CharLocation | null>
} {
  const raw: RawChar[] = []
  for (const token of tokens) {
    if (token.kind === 'space') {
      raw.push({ ch: ' ', loc: null })
      continue
    }
    const value = token.node.nodeValue
    if (!value) continue
    for (let i = 0; i < value.length; i++) {
      raw.push({ ch: value[i]!, loc: { node: token.node, offset: i } })
    }
  }
  return finalizeRawChars(raw)
}

/** Extract clean, TTS-ready text AND a per-character map back to live DOM Text nodes. */
export function extractElementTextWithMap(el: Element): {
  text: string
  charLocations: Array<CharLocation | null>
} {
  const ctx = createExtractionContext(el.ownerDocument)
  const raw: RawChar[] = []
  const atomic = isAtomicHeading(el)
  for (const child of Array.from(el.childNodes)) {
    collectRawChars(child, raw, ctx, atomic)
  }
  return finalizeRawChars(raw)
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

function hasReadableWords(text: string): boolean {
  return /[A-Za-z0-9]/.test(text)
}

function isHeadingStyledElement(el: HTMLElement, ctx: ExtractionContext): boolean {
  if (roleOf(el) === 'heading') return true

  const hints = getHintString(el)
  if (hints && HEADING_HINT_RE.test(hints) && !LEAF_META_HINT_RE.test(hints)) {
    return true
  }

  const { fontSize, fontWeight } = getElementStyleInfo(el, ctx)
  if (!Number.isNaN(fontSize)) {
    if (fontSize >= 20) return true
    if (fontSize >= 18 && !Number.isNaN(fontWeight) && fontWeight >= 600) return true
  }

  return false
}

function hasMetaHint(el: Element): boolean {
  const hints = getHintString(el)
  return Boolean(hints && LEAF_META_HINT_RE.test(hints))
}

function collectValidSemanticRoots(doc: Document, body: HTMLElement, ctx: ExtractionContext): {
  semanticRoots: Set<HTMLElement>
  rootAncestors: Set<Element>
} {
  const semanticRoots = new Set<HTMLElement>()
  const rootAncestors = new Set<Element>()

  for (const el of Array.from(doc.querySelectorAll('article, main, [role="main"]'))) {
    if (!(el instanceof HTMLElement)) continue
    if (el !== body && !body.contains(el)) continue
    if (getElementStyleInfo(el, ctx).hidden) continue

    let blocked = false
    let cur: Element | null = el.parentElement
    while (cur && cur !== body && cur !== doc.documentElement) {
      if (isHardExcludedElement(cur, ctx, { allowForm: true })) {
        blocked = true
        break
      }
      cur = cur.parentElement
    }
    if (blocked) continue

    semanticRoots.add(el)
    cur = el.parentElement
    while (cur && cur !== doc.documentElement) {
      rootAncestors.add(cur)
      cur = cur.parentElement
    }
  }

  return { semanticRoots, rootAncestors }
}

function addStats(
  statsMap: Map<HTMLElement, ContainerStats>,
  startEl: HTMLElement,
  body: HTMLElement,
  delta: Partial<ContainerStats>,
): void {
  let cur: HTMLElement | null = startEl
  while (cur) {
    let entry = statsMap.get(cur)
    if (!entry) {
      entry = { proseLength: 0, paragraphCount: 0, visibleTextChars: 0, visibleLinkChars: 0 }
      statsMap.set(cur, entry)
    }
    if (delta.proseLength) entry.proseLength += delta.proseLength
    if (delta.paragraphCount) entry.paragraphCount += delta.paragraphCount
    if (delta.visibleTextChars) entry.visibleTextChars += delta.visibleTextChars
    if (delta.visibleLinkChars) entry.visibleLinkChars += delta.visibleLinkChars
    if (cur === body) break
    cur = cur.parentElement
  }
}

function computeContainerScore(container: HTMLElement, stats: ContainerStats | undefined): number {
  if (!stats || stats.proseLength < 80) return 0

  const totalText = Math.max(1, stats.visibleTextChars)
  const linkRatio = Math.min(1, stats.visibleLinkChars / totalText)
  if (linkRatio > 0.55) return stats.proseLength * 0.1

  let score = stats.proseLength * (1 - linkRatio * 0.7) + stats.paragraphCount * 40

  const tag = tagOf(container)
  if (tag === 'article') score *= 1.35
  else if (tag === 'main' || roleOf(container) === 'main') {
    score *= 1.25
  }

  const hints = getHintString(container, tag !== 'section')
  if (hints) {
    if (POSITIVE_HINT_RE.test(hints)) score *= 1.15
    if (matchesNegativeHint(hints)) score *= 0.2
  }

  return score
}

type DocumentAnalysis = {
  body: HTMLElement
  container: HTMLElement
  runs: CollectedRun[]
  ctx: ExtractionContext
}

function analyzeDocument(doc: Document): DocumentAnalysis {
  const body = doc.body ?? doc.documentElement
  const ctx = createExtractionContext(doc)
  const { semanticRoots, rootAncestors } = collectValidSemanticRoots(doc, body, ctx)

  const runs: CollectedRun[] = []
  const statsMap = new Map<HTMLElement, ContainerStats>()
  const candidates = new Set<HTMLElement>(semanticRoots)

  let pendingOwner: HTMLElement | null = null
  let pendingTokens: RunToken[] = []
  let pendingRawParts: string[] = []
  let pendingLinkChars = 0
  let pendingTier1Trusted = false
  let pendingAtomicHeading = false

  const flushRun = (): void => {
    if (!pendingOwner || pendingTokens.length === 0) {
      pendingTokens = []
      pendingRawParts = []
      pendingLinkChars = 0
      return
    }

    const owner = pendingOwner
    const tokens = pendingTokens
    const rawJoined = pendingRawParts.join('')
    const linkChars = pendingLinkChars
    const tier1Trusted = pendingTier1Trusted
    const atomicHeading = pendingAtomicHeading

    pendingTokens = []
    pendingRawParts = []
    pendingLinkChars = 0

    const text = cleanSpokenText(rawJoined)
    if (!text || !hasReadableWords(text)) return

    const ownerTag = tagOf(owner)
    const ownerIsTier1 = isTier1Semantic(owner)
    const ownerIsDetails = ownerTag === 'details'
    const metaHint = !ownerIsTier1 && hasMetaHint(owner)
    let accepted = false
    let isHeading = atomicHeading || isAtomicHeading(owner)

    if (ownerIsTier1) {
      accepted = true
    } else if (ownerIsDetails) {
      accepted = !metaHint
    } else if (tier1Trusted && !metaHint) {
      accepted = true
    } else {
      const headingLike = isHeadingStyledElement(owner, ctx)
      const wordCount = text.split(/\s+/).length
      const linkRatio = linkChars / Math.max(1, text.length)
      const headingPass =
        headingLike && (!metaHint || roleOf(owner) === 'heading') && text.length >= 2 && text.length <= 240
      const prosePass = !metaHint && text.length >= 40 && wordCount >= 5 && linkRatio <= 0.5
      if (headingPass || prosePass) {
        accepted = true
        if (headingPass && !prosePass) isHeading = true
      }
    }

    if (!accepted) return

    const isParagraphLike =
      !isHeading && (ownerTag === 'p' || ownerTag === 'dd' || ownerTag === 'div' || ownerTag === 'details' || !ownerIsTier1)

    runs.push({
      owner,
      tokens,
      text,
      linkChars,
      isHeading,
      isParagraphLike,
    })

    if (!isHeading && text.length >= 25) {
      addStats(statsMap, owner, body, {
        proseLength: text.length,
        paragraphCount: isParagraphLike ? 1 : 0,
      })

      if (text.length >= 40) {
        const parent = owner.parentElement
        if (parent && !NON_CANDIDATE_CONTAINERS.has(tagOf(parent))) {
          candidates.add(parent)
        }
      }
    }
  }

  const walk = (
    node: Node,
    currentOwner: HTMLElement,
    state: {
      inLink: boolean
      softExcluded: boolean
      insideAtomicHeading: boolean
      insideTier1: boolean
      insideFigure: boolean
    },
  ): void => {
    if (node.nodeType === 3) {
      if (state.softExcluded || state.insideFigure) return
      const textNode = node as Text
      const value = textNode.nodeValue
      if (!value) return

      const trimmedLen = value.trim().length
      if (trimmedLen > 0) {
        addStats(statsMap, currentOwner, body, {
          visibleTextChars: trimmedLen,
          visibleLinkChars: state.inLink ? trimmedLen : 0,
        })
      }

      if (pendingOwner !== currentOwner) {
        flushRun()
        pendingOwner = currentOwner
        pendingTier1Trusted = state.insideTier1
        pendingAtomicHeading = state.insideAtomicHeading
      }
      pendingTokens.push({ kind: 'text', node: textNode })
      pendingRawParts.push(value)
      if (state.inLink) pendingLinkChars += trimmedLen
      return
    }

    if (node.nodeType !== 1) return
    const el = node as Element
    const tag = tagOf(el)

    if (tag === 'br') {
      if (!state.softExcluded && !state.insideFigure) {
        if (pendingOwner !== currentOwner) {
          flushRun()
          pendingOwner = currentOwner
          pendingTier1Trusted = state.insideTier1
          pendingAtomicHeading = state.insideAtomicHeading
        }
        pendingTokens.push({ kind: 'space' })
        pendingRawParts.push(' ')
      }
      return
    }

    const isRoot = el instanceof HTMLElement && semanticRoots.has(el)
    const isRootAncestor = rootAncestors.has(el)

    // Hard exclusions always prune unless a page-wrapping <form> contains a semantic root.
    if (
      isHardExcludedElement(el, ctx, {
        allowForm: isRootAncestor,
        allowHeadingButton: isAllowedHeadingButton(el, state.insideAtomicHeading),
      })
    ) {
      return
    }

    if (isStandaloneCodeBlock(el, ctx) || isFootnoteSup(el)) return

    // Soft exclusions (negative hints or page-wrapping <form>) prune unless descending to a semantic root.
    let nextSoftExcluded = isRoot ? false : state.softExcluded
    if (!nextSoftExcluded && !state.insideAtomicHeading) {
      const softHit = tag === 'form' || isSoftExcludedElement(el)
      if (softHit) {
        if (!isRootAncestor) return
        nextSoftExcluded = true
      }
    }

    // Closed <details> only renders its first direct <summary> child (skipping all other children & loose text).
    if (tag === 'details' && !el.hasAttribute('open')) {
      if (nextSoftExcluded) return
      const firstSummary = Array.from(el.children).find((child) => tagOf(child) === 'summary')
      if (firstSummary) {
        walk(firstSummary, currentOwner, {
          ...state,
          softExcluded: false,
          insideFigure: false,
        })
      }
      return
    }

    // Inside <figure>, only allow <blockquote> pull quotes (skip image captions/credits).
    if (tag === 'figure') {
      if (nextSoftExcluded) return
      const quotes = Array.from(el.querySelectorAll('blockquote'))
      if (quotes.length === 0) return
      flushRun()
      for (const child of Array.from(el.childNodes)) {
        walk(child, currentOwner, {
          ...state,
          softExcluded: false,
          insideFigure: true,
        })
      }
      flushRun()
      return
    }

    if (state.insideFigure) {
      if (tag === 'blockquote' && el instanceof HTMLElement) {
        flushRun()
        for (const child of Array.from(el.childNodes)) {
          walk(child, el, {
            inLink: state.inLink,
            softExcluded: false,
            insideAtomicHeading: false,
            insideTier1: true,
            insideFigure: false,
          })
        }
        flushRun()
      } else {
        for (const child of Array.from(el.childNodes)) {
          walk(child, currentOwner, state)
        }
      }
      return
    }

    // Check unordered lists with the prose-vs-chrome heuristic.
    if (tag === 'ul' && !nextSoftExcluded) {
      if (isNonProseList(el, ctx)) {
        // Still record visible link/text stats so link-heavy containers score accurately.
        const countSkippedUl = (n: Node, inLink: boolean): void => {
          if (n.nodeType === 3) {
            const len = (n.nodeValue ?? '').trim().length
            if (len > 0) {
              addStats(statsMap, currentOwner, body, {
                visibleTextChars: len,
                visibleLinkChars: inLink ? len : 0,
              })
            }
            return
          }
          if (n.nodeType !== 1) return
          const c = n as Element
          if (isHardExcludedElement(c, ctx)) return
          for (const g of Array.from(c.childNodes)) {
            countSkippedUl(g, inLink || tagOf(c) === 'a')
          }
        }
        countSkippedUl(el, state.inLink)
        return
      }
    }

    const info = getElementStyleInfo(el, ctx)
    const nextInLink = state.inLink || tag === 'a'

    // Inside an atomic heading (h1-h6, summary, dt, role="heading"), keep inner wrappers in the same block,
    // inserting a space at block boundaries so words never fuse.
    if (state.insideAtomicHeading && !isTier1Semantic(el)) {
      if (info.isBlock && pendingTokens.length > 0) {
        pendingTokens.push({ kind: 'space' })
        pendingRawParts.push(' ')
      }
      for (const child of Array.from(el.childNodes)) {
        walk(child, currentOwner, {
          ...state,
          inLink: nextInLink,
          softExcluded: nextSoftExcluded,
        })
      }
      if (info.isBlock && pendingTokens.length > 0) {
        pendingTokens.push({ kind: 'space' })
        pendingRawParts.push(' ')
      }
      return
    }

    // Inside a <p>, keep block-styled inline tags (e.g. <span style="display:block">) within the <p>
    // with a space boundary so lines neither fuse nor get dropped as short Tier-2 blocks.
    if (
      tagOf(currentOwner) === 'p' &&
      !isTier1Semantic(el) &&
      !HTML_BLOCK_FALLBACK_TAGS.has(tag) &&
      info.isBlock
    ) {
      if (pendingTokens.length > 0) {
        pendingTokens.push({ kind: 'space' })
        pendingRawParts.push(' ')
      }
      for (const child of Array.from(el.childNodes)) {
        walk(child, currentOwner, {
          ...state,
          inLink: nextInLink,
          softExcluded: nextSoftExcluded,
        })
      }
      if (pendingTokens.length > 0) {
        pendingTokens.push({ kind: 'space' })
        pendingRawParts.push(' ')
      }
      return
    }

    if (info.isBlock && el instanceof HTMLElement) {
      flushRun()
      const elIsAtomicHeading = isAtomicHeading(el)
      const elIsTier1 = isTier1Semantic(el)
      for (const child of Array.from(el.childNodes)) {
        walk(child, el, {
          inLink: nextInLink,
          softExcluded: nextSoftExcluded,
          insideAtomicHeading: elIsAtomicHeading,
          insideTier1: elIsTier1 || state.insideTier1,
          insideFigure: false,
        })
      }
      flushRun()
      return
    }

    // Inline or display:contents element: descend keeping current block owner.
    for (const child of Array.from(el.childNodes)) {
      walk(child, currentOwner, {
        ...state,
        inLink: nextInLink,
        softExcluded: nextSoftExcluded,
      })
    }
  }

  for (const child of Array.from(body.childNodes)) {
    walk(child, body, {
      inLink: false,
      softExcluded: false,
      insideAtomicHeading: false,
      insideTier1: false,
      insideFigure: false,
    })
  }
  flushRun()

  // Score candidate containers using the single-pass bottom-up stats.
  let bestEl: HTMLElement = body
  let bestScore = computeContainerScore(body, statsMap.get(body)) * 0.85

  for (const candidate of candidates) {
    if (candidate === body) continue
    const score = computeContainerScore(candidate, statsMap.get(candidate))
    if (score > bestScore) {
      bestScore = score
      bestEl = candidate
    }
  }

  // If a tighter valid <article> inside bestEl holds almost all the same prose, prefer <article>.
  if (tagOf(bestEl) !== 'article') {
    const nestedArticles = Array.from(semanticRoots).filter(
      (el) => tagOf(el) === 'article' && el !== bestEl && bestEl.contains(el),
    )
    if (nestedArticles.length === 1) {
      const article = nestedArticles[0]!
      const articleScore = computeContainerScore(article, statsMap.get(article))
      if (articleScore > 0 && articleScore >= bestScore * 0.75) {
        bestEl = article
      }
    }
  }

  return { body, container: bestEl, runs, ctx }
}

/**
 * Locate the Main Content Container on the live page without mutating the DOM.
 * Prefers semantic `<article>` / `<main>` or the highest-scoring prose container,
 * falling back to `document.body` on minimal pages.
 */
export function findMainContentContainer(doc: Document): HTMLElement {
  if (!doc.body) return doc.documentElement
  return analyzeDocument(doc).container
}

/** Find a standalone page title sitting just before `<article>` inside `<main>`. */
function findLeadingTitleRun(
  container: HTMLElement,
  runs: CollectedRun[],
  ctx: ExtractionContext,
): CollectedRun | null {
  const main = container.closest('main, [role="main"]')
  if (!main || main === container) return null

  // If the container already has an <h1>, don't duplicate.
  if (container.querySelector('h1')) return null

  for (const run of runs) {
    if (!main.contains(run.owner)) continue
    if (container.contains(run.owner)) continue
    if ((run.owner.compareDocumentPosition(container) & Node.DOCUMENT_POSITION_FOLLOWING) === 0) {
      continue
    }
    const tag = tagOf(run.owner)
    if (tag === 'h1' || roleOf(run.owner) === 'heading' || isHeadingStyledElement(run.owner, ctx)) {
      return run
    }
  }

  return null
}

/**
 * Extract the ordered list of readable Blocks from the live page's Main Content Container.
 * Uses a single pruned DOM walk with two-tier semantic/generic leaf-block discovery.
 */
export function extractBlocks(doc: Document): Block[] {
  if (!doc.body) return []
  const { container, runs, ctx } = analyzeDocument(doc)

  const containerRuns = runs.filter((run) => container.contains(run.owner))
  const leadingTitle = findLeadingTitleRun(container, runs, ctx)
  const orderedRuns = leadingTitle ? [leadingTitle, ...containerRuns] : containerRuns

  const blocks: Block[] = []
  let index = 0

  for (const run of orderedRuns) {
    const { text, charLocations } = materializeRunTokens(run.tokens)
    if (!text || !hasReadableWords(text)) continue
    blocks.push({
      id: `block-${index}`,
      element: run.owner,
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

/** Resolve any DOM event target inside a Block back to its most specific index in `blocks` (or -1). */
export function findBlockIndexForElement(blocks: Block[], target: EventTarget | null): number {
  if (!(target instanceof Node)) return -1

  let bestIndex = -1
  let bestElement: HTMLElement | null = null
  const tiedIndices: number[] = []

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!
    if (block.element !== target && !block.element.contains(target)) continue

    if (!bestElement || (bestElement !== block.element && bestElement.contains(block.element))) {
      bestElement = block.element
      bestIndex = i
      tiedIndices.length = 0
      tiedIndices.push(i)
    } else if (bestElement === block.element) {
      tiedIndices.push(i)
    }
  }

  if (tiedIndices.length <= 1) return bestIndex

  // Multiple runs share the same element (mixed content): match the run owning `target`.
  for (const idx of tiedIndices) {
    const block = blocks[idx]!
    for (const loc of block.charLocations) {
      if (loc && (loc.node === target || target.contains(loc.node))) {
        return idx
      }
    }
  }

  return bestIndex
}

export function isReadableArticle(blocks: Array<Pick<Block, 'text'> & Partial<Pick<Block, 'element'>>>): boolean {
  if (blocks.length < 3) return false
  let words = 0
  let substantialBlocks = 0
  let hasElements = false

  for (const block of blocks) {
    const count = block.text.match(/\S+/g)?.length ?? 0
    words += count
    if (block.element) {
      hasElements = true
      const tag = tagOf(block.element)
      if (count >= 20 || ((tag === 'p' || tag === 'blockquote' || tag === 'dd') && count >= 8)) {
        substantialBlocks += 1
      }
    }
  }

  if (words < 180) return false
  if (hasElements && substantialBlocks < 2) return false
  return true
}
