import { describe, expect, it, vi } from 'vitest'
import { isReadableArticle, createRangeForBlockSpan, extractBlocks, findBlockIndexForElement } from './extractor.ts'

describe('extractBlocks', () => {
  it('isolates article content and skips nav, sidebar, images, figures, pre code, and tables', () => {
    document.body.innerHTML = `
      <header>
        <nav><a href="/">Home</a><a href="/about">About</a></nav>
      </header>
      <aside class="sidebar">
        <p>Subscribe to our newsletter for weekly updates and exclusive deals today.</p>
      </aside>
      <main>
        <article>
          <header>
            <h1>How Local TTS Works</h1>
          </header>
          <figure>
            <img src="/diagram.png" alt="Architecture diagram" />
            <figcaption>Figure 1: Pipeline diagram</figcaption>
          </figure>
          <p>First paragraph explains why local synthesis feels fast when chunked properly.<sup>[1]</sup></p>
          <pre><code>const x = await fetch('http://127.0.0.1:8000/tts')</code></pre>
          <table>
            <tr><th>Model</th><th>Speed</th></tr>
            <tr><td>Kokoro</td><td>Fast</td></tr>
          </table>
          <p>Second paragraph mentions https://example.com/long-url inline and stays readable.</p>
          <div class="comments">
            <p>User comment that should not be read as part of the main article body.</p>
          </div>
        </article>
      </main>
      <footer>
        <p>Copyright 2026 Example Corp. All rights reserved.</p>
      </footer>
    `

    const blocks = extractBlocks(document)
    const texts = blocks.map((b) => b.text)

    expect(texts).toEqual([
      'How Local TTS Works',
      'First paragraph explains why local synthesis feels fast when chunked properly.',
      'Second paragraph mentions inline and stays readable.',
    ])
  })

  it('does not double-read blockquotes or list items containing inner paragraphs, reads prose <ul>, and skips link/tag <ul>', () => {
    document.body.innerHTML = `
      <article>
        <blockquote>
          <p>Quoted wisdom inside a paragraph should only be read once.</p>
        </blockquote>
        <ol>
          <li><p>First numbered step wrapped in a paragraph element with enough text.</p></li>
          <li>Second plain numbered step in the article list.</li>
        </ol>
        <ul>
          <li>Fast</li>
          <li>Private</li>
          <li><a href="/kokoro">Kokoro-82M</a> runs local English synthesis right on your machine.</li>
        </ul>
        <ul class="tags">
          <li>AI</li>
          <li>TTS</li>
        </ul>
        <ul>
          <li><a href="/related-1">Related Article One</a></li>
          <li><a href="/related-2">Related Article Two</a></li>
          <li><a href="/related-3">Related Article Three</a></li>
        </ul>
      </article>
    `

    const blocks = extractBlocks(document)
    expect(blocks.map((b) => b.text)).toEqual([
      'Quoted wisdom inside a paragraph should only be read once.',
      'First numbered step wrapped in a paragraph element with enough text.',
      'Second plain numbered step in the article list.',
      'Fast',
      'Private',
      'Kokoro-82M runs local English synthesis right on your machine.',
    ])
  })

  it('includes readable leaf divs (div titles and div prose) while skipping metadata divs', () => {
    document.body.innerHTML = `
      <main>
        <div class="post-title" style="font-size: 28px">Div Based Page Title</div>
        <article>
          <div class="meta">5 min read</div>
          <div class="author">By Jane Doe</div>
          <div>This is a substantial paragraph rendered inside a plain leaf div element rather than a p tag.</div>
          <p>Regular paragraph right below the div paragraph for good measure.</p>
        </article>
      </main>
    `

    const blocks = extractBlocks(document)
    expect(blocks.map((b) => b.text)).toEqual([
      'Div Based Page Title',
      'This is a substantial paragraph rendered inside a plain leaf div element rather than a p tag.',
      'Regular paragraph right below the div paragraph for good measure.',
    ])
  })

  it('maps cleaned word character offsets back to live DOM Ranges across inline tags', () => {
    document.body.innerHTML = `
      <article>
        <p>Hello <strong>Read2Me</strong><sup>[1]</sup> works well.</p>
      </article>
    `

    const blocks = extractBlocks(document)
    expect(blocks).toHaveLength(1)
    const block = blocks[0]!
    expect(block.text).toBe('Hello Read2Me works well.')

    const start = block.text.indexOf('Read2Me')
    const range = createRangeForBlockSpan(block, start, start + 'Read2Me'.length)
    expect(range).not.toBeNull()
    expect(range?.toString()).toBe('Read2Me')

    const worksStart = block.text.indexOf('works')
    const worksRange = createRangeForBlockSpan(block, worksStart, worksStart + 'works'.length)
    expect(worksRange?.toString()).toBe('works')
  })

  it('skips hidden elements, aria-hidden elements, and Read2Me UI', () => {
    document.body.innerHTML = `
      <article>
        <p>Visible opening paragraph with real readable prose for the listener.</p>
        <p hidden>Hidden attribute paragraph should be ignored.</p>
        <p aria-hidden="true">Aria hidden paragraph should be ignored.</p>
        <p style="display:none">Display none paragraph should be ignored.</p>
        <div data-read2me-ui="miniplayer"><p>Read2Me internal UI text</p></div>
      </article>
    `

    const blocks = extractBlocks(document)
    expect(blocks.map((b) => b.text)).toEqual([
      'Visible opening paragraph with real readable prose for the listener.',
    ])
  })

  it('resolves clicks on nested inline elements back to their owning Block index', () => {
    document.body.innerHTML = `
      <article>
        <p>Intro paragraph with a <strong>bold word</strong> inside.</p>
        <p>Second paragraph with a <a href="#ref">link</a> inside.</p>
      </article>
    `

    const blocks = extractBlocks(document)
    const strong = document.querySelector('strong')
    const link = document.querySelector('a')

    expect(findBlockIndexForElement(blocks, strong)).toBe(0)
    expect(findBlockIndexForElement(blocks, link)).toBe(1)
    expect(findBlockIndexForElement(blocks, document.body)).toBe(-1)
  })

  it('reads <summary> titles and open <details> bodies while skipping collapsed <details> bodies and nested articles', () => {
    document.body.innerHTML = `
      <article>
        <h1>Frequently Asked Questions</h1>
        <details open>
          <summary>How does Read2Me work?</summary>
          <p>It synthesizes readable blocks locally without leaving the page.</p>
        </details>
        <details open>
          <summary>Does it handle unwrapped text?</summary>
          Yes, direct text inside an open details element is read too.
        </details>
        <details>
          <summary>What is hidden when collapsed?</summary>
          Loose hidden text inside closed details.
          <p>Collapsed paragraph should not be read while closed.</p>
          <article>
            <p>A nested article inside closed details must never win container selection or be read aloud.</p>
          </article>
        </details>
      </article>
    `

    const blocks = extractBlocks(document)
    expect(blocks.map((b) => b.text)).toEqual([
      'Frequently Asked Questions',
      'How does Read2Me work?',
      'It synthesizes readable blocks locally without leaving the page.',
      'Does it handle unwrapped text?',
      'Yes, direct text inside an open details element is read too.',
      'What is hidden when collapsed?',
    ])
  })

  it('extracts <dl>, <dt>, and <dd> terms and definitions without double-reading inner paragraphs', () => {
    document.body.innerHTML = `
      <article>
        <dl>
          <dt>Continuous Reading</dt>
          <dd>The core interaction where Read2Me advances automatically across readable blocks.</dd>
          <dt>Block</dt>
          <dd><p>A unit of readable content synthesized and highlighted as one piece.</p></dd>
        </dl>
      </article>
    `

    const blocks = extractBlocks(document)
    expect(blocks.map((b) => b.text)).toEqual([
      'Continuous Reading',
      'The core interaction where Read2Me advances automatically across readable blocks.',
      'Block',
      'A unit of readable content synthesized and highlighted as one piece.',
    ])
  })

  it('reads <blockquote> inside <figure> while skipping figure captions and photo credits', () => {
    document.body.innerHTML = `
      <article>
        <figure>
          <img src="/photo.jpg" alt="Photo" />
          <p>Photo credit: Jane Doe</p>
          <figcaption>An illustrative photo caption.</figcaption>
        </figure>
        <figure>
          <blockquote>
            <p>Good prose deserves to be heard clearly.</p>
          </blockquote>
          <figcaption>— Anonymous</figcaption>
        </figure>
      </article>
    `

    const blocks = extractBlocks(document)
    expect(blocks.map((b) => b.text)).toEqual([
      'Good prose deserves to be heard clearly.',
    ])
  })

  it('preserves headings/sections with negative-sounding ids, <main><header><h1>, and <main> inside layout/form wrappers while blocking <aside><article>', () => {
    document.body.innerHTML = `
      <div class="layout has-sidebar">
        <aside>
          <article>
            <p>Sidebar promo article with plenty of words that must never win selection or leak into main reading.</p>
          </article>
        </aside>
        <form id="page-form">
          <main>
            <header>
              <h1>Understanding Semantic Extraction</h1>
            </header>
            <section id="related-work">
              <h2 id="related-work-heading" class="section-header">Related Work</h2>
              <p>Earlier extractors dropped sections whose auto-generated anchor IDs matched negative keywords.</p>
            </section>
          </main>
        </form>
      </div>
    `

    const blocks = extractBlocks(document)
    expect(blocks.map((b) => b.text)).toEqual([
      'Understanding Semantic Extraction',
      'Related Work',
      'Earlier extractors dropped sections whose auto-generated anchor IDs matched negative keywords.',
    ])
  })

  it('excludes inline SVG titles/text, supports WAI-ARIA button accordions, and keeps long 20px paragraphs', () => {
    const longLargeProse =
      'This is a legitimate twenty-pixel lead paragraph that easily exceeds two hundred and forty characters in length so that heading styling heuristics never accidentally discard long editorial prose blocks on modern typography-heavy publishing sites.'

    document.body.innerHTML = `
      <article>
        <h3>
          <button aria-expanded="false" aria-controls="panel-1">
            Can accordion buttons be read?
            <svg viewBox="0 0 10 10"><title>Chevron icon</title><text>v</text></svg>
          </button>
        </h3>
        <div id="panel-1"><p>Collapsed ARIA panel body should stay hidden.</p></div>
        <button>Share article</button>
        <div style="font-size: 20px">${longLargeProse}</div>
        <p><span style="display: block">One line</span><span style="display: block">Two line</span></p>
        <callout-box style="display: block">Custom light-DOM prose elements with block display and enough readable words are discovered automatically.</callout-box>
      </article>
    `

    const blocks = extractBlocks(document)
    expect(blocks.map((b) => b.text)).toEqual([
      'Can accordion buttons be read?',
      longLargeProse,
      'One line Two line',
      'Custom light-DOM prose elements with block display and enough readable words are discovered automatically.',
    ])
  })

  it('preserves reading order and target resolution for mixed inline/block list items', () => {
    document.body.innerHTML = `
      <article>
        <ol>
          <li id="outer">Before<ol><li id="inner">Nested</li></ol>After</li>
        </ol>
      </article>
    `

    const blocks = extractBlocks(document)
    expect(blocks.map((b) => b.text)).toEqual(['Before', 'Nested', 'After'])

    const outer = document.getElementById('outer')!
    const inner = document.getElementById('inner')!
    const afterText = outer.lastChild!

    expect(findBlockIndexForElement(blocks, inner)).toBe(1)
    expect(findBlockIndexForElement(blocks, afterText)).toBe(2)
  })

  it('caches getComputedStyle lookups to O(elements) on large articles', () => {
    const paragraphs = Array.from(
      { length: 100 },
      (_, i) => `<p>Paragraph number ${i} has enough readable words to be scored and extracted cleanly.</p>`,
    ).join('')
    document.body.innerHTML = `<main><article>${paragraphs}</article></main>`

    let styleCalls = 0
    const origGetComputedStyle = window.getComputedStyle.bind(window)
    const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
      styleCalls += 1
      return origGetComputedStyle(el, pseudo)
    })

    try {
      const blocks = extractBlocks(document)
      expect(blocks).toHaveLength(100)
      expect(styleCalls).toBeLessThan(150)
    } finally {
      spy.mockRestore()
    }
  })
})

it('does not auto-dock on non-article card/bullet listings with many short items', () => {
  const items = Array.from({ length: 40 }, (_, i) => `<li>Short dashboard item ${i} here</li>`).join('')
  document.body.innerHTML = `<main><ul>${items}</ul></main>`
  const blocks = extractBlocks(document)
  expect(blocks.length).toBe(40)
  expect(isReadableArticle(blocks)).toBe(false)
})

it('auto-docks only at three blocks and 180 words', () => {
  const blocks = (...counts: number[]) => counts.map(n => ({ text: 'word  '.repeat(n) }))
  expect(isReadableArticle(blocks(90, 90))).toBe(false)
  expect(isReadableArticle(blocks(60, 60, 59))).toBe(false)
  expect(isReadableArticle(blocks(60, 60, 60))).toBe(true)
})
