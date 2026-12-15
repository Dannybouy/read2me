import type { PlaybackSnapshot } from './playback.ts'

export type TestBarCallbacks = {
  onReadPage: () => void
  onTogglePickMode: () => void
  onSpeakSelection: () => void
  onTogglePlayPause: () => void
  onPrevBlock: () => void
  onNextBlock: () => void
  onStop: () => void
  onClose: () => void
}

export type TestBarViewState = {
  playback: PlaybackSnapshot
  pickMode: boolean
  detectedBlockCount: number
}

const HOST_ATTR = 'data-read2me-ui'

const BAR_CSS = `
:host {
  all: initial;
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 2147483647;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}

.panel {
  background: #14161a;
  color: #f3f4f6;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 10px;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.36);
  padding: 10px 12px;
  min-width: 310px;
  max-width: 420px;
  font-size: 12px;
  line-height: 1.35;
}

.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.title {
  font-weight: 600;
  font-size: 12px;
  letter-spacing: 0.01em;
  color: #e5e7eb;
}

.badge {
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  padding: 2px 6px;
  border-radius: 999px;
  background: rgba(59, 130, 246, 0.22);
  color: #93c5fd;
  margin-left: 6px;
}

.close-btn {
  background: transparent;
  color: #9ca3af;
  border: none;
  cursor: pointer;
  font-size: 16px;
  line-height: 1;
  padding: 2px 4px;
  border-radius: 4px;
}

.close-btn:hover {
  color: #ffffff;
  background: rgba(255, 255, 255, 0.08);
}

.row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 6px;
}

button.ctrl {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: #1f242d;
  color: #f3f4f6;
  border-radius: 6px;
  padding: 5px 9px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background 100ms ease, border-color 100ms ease;
}

button.ctrl:hover:not(:disabled) {
  background: #2b3240;
  border-color: rgba(255, 255, 255, 0.28);
}

button.ctrl:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}

button.ctrl.primary {
  background: #2563eb;
  border-color: #3b82f6;
  color: #ffffff;
}

button.ctrl.primary:hover:not(:disabled) {
  background: #1d4ed8;
}

button.ctrl.active {
  background: #059669;
  border-color: #10b981;
  color: #ffffff;
}

.status {
  color: #9ca3af;
  font-size: 11px;
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.status.error {
  color: #fca5a5;
}
`

function formatStatus(state: TestBarViewState): { text: string; isError: boolean } {
  const { playback, pickMode, detectedBlockCount } = state

  if (playback.status === 'error') {
    return { text: playback.errorMessage ?? 'Playback error', isError: true }
  }

  if (pickMode && playback.status === 'idle') {
    return {
      text: `Click any highlighted paragraph (${detectedBlockCount} blocks found · Esc to cancel)`,
      isError: false,
    }
  }

  if (playback.status === 'loading') {
    const label =
      playback.mode === 'selection'
        ? `Loading selection · chunk ${playback.chunkIndex + 1}/${playback.chunkCount}`
        : `Loading block ${playback.itemIndex + 1}/${playback.itemCount} · chunk ${playback.chunkIndex + 1}/${playback.chunkCount}`
    return { text: label, isError: false }
  }

  if (playback.status === 'playing' || playback.status === 'paused') {
    const verb = playback.status === 'playing' ? 'Playing' : 'Paused'
    const label =
      playback.mode === 'selection'
        ? `${verb} selection · chunk ${playback.chunkIndex + 1}/${playback.chunkCount}`
        : `${verb} · block ${playback.itemIndex + 1}/${playback.itemCount} · chunk ${playback.chunkIndex + 1}/${playback.chunkCount}`
    return { text: label, isError: false }
  }

  return {
    text:
      detectedBlockCount > 0
        ? `Ready · ${detectedBlockCount} readable blocks detected`
        : 'Ready · select text or click Read Page',
    isError: false,
  }
}

/**
 * Minimal temporary Shadow DOM toolbar for testing the reading engine before the full M3 UI.
 */
export class TestBar {
  private readonly doc: Document
  private readonly callbacks: TestBarCallbacks
  private host: HTMLDivElement | null = null
  private visible = false

  private readPageBtn: HTMLButtonElement | null = null
  private pickBtn: HTMLButtonElement | null = null
  private selectionBtn: HTMLButtonElement | null = null
  private playPauseBtn: HTMLButtonElement | null = null
  private prevBtn: HTMLButtonElement | null = null
  private nextBtn: HTMLButtonElement | null = null
  private stopBtn: HTMLButtonElement | null = null
  private statusEl: HTMLDivElement | null = null

  constructor(callbacks: TestBarCallbacks, doc: Document = document) {
    this.callbacks = callbacks
    this.doc = doc
  }

  isVisible(): boolean {
    return this.visible
  }

  show(state: TestBarViewState): void {
    if (!this.host) {
      this.mount()
    }
    if (this.host) {
      this.host.style.display = 'block'
    }
    this.visible = true
    this.render(state)
  }

  hide(): void {
    if (this.host) {
      this.host.style.display = 'none'
    }
    this.visible = false
  }

  render(state: TestBarViewState): void {
    if (!this.host) return
    const { playback, pickMode } = state
    const isActive =
      playback.status === 'loading' ||
      playback.status === 'playing' ||
      playback.status === 'paused'
    const isPageMode = isActive && playback.mode === 'page'

    if (this.pickBtn) {
      this.pickBtn.textContent = pickMode ? 'Click to Read: ON' : 'Click to Read'
      this.pickBtn.classList.toggle('active', pickMode)
    }

    if (this.playPauseBtn) {
      this.playPauseBtn.textContent = playback.status === 'paused' ? 'Resume' : 'Pause'
      this.playPauseBtn.disabled = playback.status !== 'playing' && playback.status !== 'paused'
    }

    if (this.stopBtn) {
      this.stopBtn.disabled = !isActive
    }

    if (this.prevBtn) {
      this.prevBtn.disabled = !isPageMode || playback.itemIndex <= 0
    }

    if (this.nextBtn) {
      this.nextBtn.disabled = !isPageMode || playback.itemIndex >= playback.itemCount - 1
    }

    if (this.statusEl) {
      const formatted = formatStatus(state)
      this.statusEl.textContent = formatted.text
      this.statusEl.classList.toggle('error', formatted.isError)
    }
  }

  destroy(): void {
    this.host?.remove()
    this.host = null
    this.visible = false
  }

  private mount(): void {
    this.doc.querySelector(`[${HOST_ATTR}="testbar"]`)?.remove()

    const host = this.doc.createElement('div')
    host.setAttribute(HOST_ATTR, 'testbar')
    const shadow = host.attachShadow({ mode: 'open' })

    const style = this.doc.createElement('style')
    style.textContent = BAR_CSS

    const panel = this.doc.createElement('div')
    panel.className = 'panel'
    // Prevent button clicks from collapsing the user's active text selection on the page.
    panel.addEventListener('mousedown', (event) => {
      event.preventDefault()
    })

    const header = this.doc.createElement('div')
    header.className = 'header'

    const titleWrap = this.doc.createElement('div')
    const title = this.doc.createElement('span')
    title.className = 'title'
    title.textContent = 'Read2Me'
    const badge = this.doc.createElement('span')
    badge.className = 'badge'
    badge.textContent = 'Test'
    titleWrap.append(title, badge)

    const closeBtn = this.doc.createElement('button')
    closeBtn.className = 'close-btn'
    closeBtn.type = 'button'
    closeBtn.title = 'Hide test bar'
    closeBtn.textContent = '×'
    closeBtn.addEventListener('click', () => this.callbacks.onClose())

    header.append(titleWrap, closeBtn)

    const row1 = this.doc.createElement('div')
    row1.className = 'row'
    this.readPageBtn = this.makeButton('Read Page', 'ctrl primary', () =>
      this.callbacks.onReadPage(),
    )
    this.pickBtn = this.makeButton('Click to Read', 'ctrl', () =>
      this.callbacks.onTogglePickMode(),
    )
    this.selectionBtn = this.makeButton('Selection', 'ctrl', () =>
      this.callbacks.onSpeakSelection(),
    )
    row1.append(this.readPageBtn, this.pickBtn, this.selectionBtn)

    const row2 = this.doc.createElement('div')
    row2.className = 'row'
    this.playPauseBtn = this.makeButton('Pause', 'ctrl', () => this.callbacks.onTogglePlayPause())
    this.prevBtn = this.makeButton('Prev', 'ctrl', () => this.callbacks.onPrevBlock())
    this.nextBtn = this.makeButton('Next', 'ctrl', () => this.callbacks.onNextBlock())
    this.stopBtn = this.makeButton('Stop', 'ctrl', () => this.callbacks.onStop())
    row2.append(this.playPauseBtn, this.prevBtn, this.nextBtn, this.stopBtn)

    this.statusEl = this.doc.createElement('div')
    this.statusEl.className = 'status'

    panel.append(header, row1, row2, this.statusEl)
    shadow.append(style, panel)
    this.doc.documentElement.appendChild(host)
    this.host = host
  }

  private makeButton(label: string, className: string, onClick: () => void): HTMLButtonElement {
    const btn = this.doc.createElement('button')
    btn.type = 'button'
    btn.className = className
    btn.textContent = label
    btn.addEventListener('click', (event) => {
      event.stopPropagation()
      onClick()
    })
    return btn
  }
}
