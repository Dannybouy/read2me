import { createRangeForBlockSpan, type Block } from './extractor.ts'
import { icon } from './icons.ts'
import type { PlaybackSnapshot } from './playback.ts'
import { createSurface, isDarkBackground } from './surface.ts'

export function gutterPosition(rect: DOMRect, firstLine: DOMRect, width: number) {
  const inset = rect.left < 44
  return {
    left: Math.max(8, Math.min(width - 38, inset ? rect.left + 6 : rect.left - 38)),
    top: Math.max(4, inset ? firstLine.top - 32 : firstLine.top + firstLine.height / 2 - 15),
  }
}

export class HoverPlay {
  private readonly host: HTMLElement
  private readonly button: HTMLButtonElement
  private readonly indices = new Map<Element, number[]>()
  private blocks: Block[] = []
  private index = -1
  private leaveTimer?: ReturnType<typeof setTimeout>
  private snapshot?: PlaybackSnapshot
  private enabled = false

  constructor(onStart: (index: number) => void, onToggle: () => void) {
    const root = createSurface(document, 'hoverplay', 2147483646)
    this.host = root.host as HTMLElement
    root.innerHTML = `<style>
      button { display:grid; place-items:center; width:30px; height:30px; padding:0;
        border:none; border-radius:50%; background:#0f9d8a; color:white; cursor:pointer;
        box-shadow:0 2px 8px rgba(0,0,0,.22); transition:transform .18s cubic-bezier(.22,1,.36,1) }
      button.dark { background:#2dd4bf; color:#082320;
        box-shadow:0 2px 10px rgba(0,0,0,.5),0 0 0 1px rgba(255,255,255,.16) }
      button:hover { transform:scale(1.08) }
      svg { width:14px; height:14px }
    </style><button></button>`
    this.button = root.querySelector('button')!
    this.button.onmousedown = e => e.preventDefault()
    this.button.onclick = () => {
      if (this.index < 0) return
      if (this.isCurrent()) onToggle()
      else onStart(this.index)
    }
  }

  setBlocks(blocks: Block[]): void {
    this.hide()
    this.blocks = blocks
    this.indices.clear()
    blocks.forEach((block, index) => {
      const list = this.indices.get(block.element)
      if (list) list.push(index)
      else this.indices.set(block.element, [index])
    })
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return
    this.enabled = enabled
    if (enabled) {
      document.addEventListener('mousemove', this.move, true)
      document.addEventListener('mouseleave', this.hide)
      window.addEventListener('scroll', this.position, true)
      window.addEventListener('resize', this.position)
    } else {
      this.hide()
      document.removeEventListener('mousemove', this.move, true)
      document.removeEventListener('mouseleave', this.hide)
      window.removeEventListener('scroll', this.position, true)
      window.removeEventListener('resize', this.position)
    }
  }

  private hide = (): void => {
    clearTimeout(this.leaveTimer)
    this.leaveTimer = undefined
    this.index = -1
    this.host.remove()
  }

  private move = (event: MouseEvent): void => {
    const path = event.composedPath()
    const target = path.find(el => el instanceof Element && this.indices.has(el)) as Element
    if (path.includes(this.host) || target) {
      clearTimeout(this.leaveTimer)
      this.leaveTimer = undefined
      if (!target) return
      const index = this.pickBlockIndex(this.indices.get(target)!, event.clientY)
      if (this.index === index) return
      this.index = index
      this.button.classList.toggle('dark', isDarkBackground(target))
      this.position()
      this.updateButton()
    } else if (this.index >= 0 && !this.leaveTimer) {
      this.leaveTimer = setTimeout(this.hide, 180)
    }
  }

  private pickBlockIndex(candidates: number[], clientY: number): number {
    if (candidates.length <= 1) return candidates[0] ?? -1
    let bestIndex = candidates[0]!
    let bestDistance = Number.POSITIVE_INFINITY
    for (const idx of candidates) {
      const block = this.blocks[idx]
      if (!block) continue
      const rect = createRangeForBlockSpan(block, 0, Math.min(1, block.text.length))?.getClientRects?.()[0]
      if (!rect || (rect.width === 0 && rect.height === 0)) continue
      const center = rect.top + rect.height / 2
      const distance = Math.abs(clientY - center)
      if (distance < bestDistance) {
        bestDistance = distance
        bestIndex = idx
      }
    }
    return bestIndex
  }

  private position = (): void => {
    const block = this.blocks[this.index]
    if (!block) return
    const rect = block.element.getBoundingClientRect()
    const line = createRangeForBlockSpan(block, 0, 1)?.getClientRects?.()[0]
    const first = line?.height ? line : new DOMRect(rect.left, rect.top, rect.width, 24)
    if (!block.element.isConnected || first.bottom < 0 || first.top > innerHeight) {
      this.hide()
      return
    }
    const { left, top } = gutterPosition(rect, first, innerWidth)
    this.host.style.left = left + 'px'
    this.host.style.top = Math.min(top, innerHeight - 34) + 'px'
    if (!this.host.isConnected) document.documentElement.append(this.host)
  }

  render(snapshot: PlaybackSnapshot): void {
    this.snapshot = snapshot
    if (this.index >= 0) this.updateButton()
  }

  private isCurrent(): boolean {
    const s = this.snapshot
    return s?.mode === 'page' && s.itemIndex === this.index &&
      (s.status === 'paused' || s.status === 'playing')
  }

  private updateButton(): void {
    const pause = this.isCurrent() && this.snapshot?.status === 'playing'
    const label = pause ? 'Pause' : this.isCurrent() ? 'Resume' : 'Read from here'
    if (this.button.getAttribute('aria-label') === label) return
    this.button.setAttribute('aria-label', label)
    this.button.innerHTML = icon(pause ? 'pause' : 'play')
  }
}
