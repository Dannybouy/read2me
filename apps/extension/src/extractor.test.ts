import { describe, expect, it } from 'vitest'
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

  it('does not double-read blockquotes or ordered list items containing inner paragraphs, and skips <ul>', () => {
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
          <li>Unordered bullet item should be skipped for now.</li>
        </ul>
      </article>
    `

    const blocks = extractBlocks(document)
    expect(blocks.map((b) => b.text)).toEqual([
      'Quoted wisdom inside a paragraph should only be read once.',
      'First numbered step wrapped in a paragraph element with enough text.',
      'Second plain numbered step in the article list.',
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
})

it('auto-docks only at three blocks and 180 words', () => {
  const blocks = (...counts: number[]) => counts.map(n => ({ text: 'word  '.repeat(n) }))
  expect(isReadableArticle(blocks(90, 90))).toBe(false)
  expect(isReadableArticle(blocks(60, 60, 59))).toBe(false)
  expect(isReadableArticle(blocks(60, 60, 60))).toBe(true)
})
