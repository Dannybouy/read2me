import { icon } from './icons.ts'
import type { VoiceInfo } from './messages.ts'
import css from './miniplayer.css?inline'
import { isReading, type PlaybackSnapshot } from './playback.ts'
import { DEFAULT_VOICES, VOICE_SAMPLE_TEXT, type EngineMode } from './settings.ts'
import { createSurface, isDarkBackground } from './surface.ts'

type Actions = {
  toggle(): void
  close(): void
  stop(): void
  seek(seconds: number): void
  setSpeed(speed: number): void
  setVoice(voice: string): void
  setEngineMode(mode: EngineMode): void
  loadVoices(): Promise<VoiceInfo[]>
  preview(voice: string, ended: () => void): Promise<void>
  stopPreview(): void
  notice(message: string): void
}

const spinner = '<i class="spinner"></i>'
const speedLabel = (speed: number) => speed.toFixed(1) + '×'

function timeLabel(seconds: number, active: boolean): string {
  const s = Math.ceil(seconds)
  if (!active) return s ? '~' + Math.ceil(s / 60) + 'm' : ''
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0')
}

type Panel = 'voice' | 'lock' | 'speed' | 'offline'

export class MiniPlayer {
  private readonly actions: Actions
  private readonly root = createSurface(document, 'miniplayer', 2147483647)
  private readonly host = this.root.host as HTMLElement
  private readonly stage: HTMLElement
  private readonly panel: HTMLElement
  private readonly primary: HTMLButtonElement
  private readonly voice: HTMLButtonElement
  private readonly speed: HTMLButtonElement
  private readonly time: HTMLElement
  private readonly listen: HTMLElement
  private snapshot!: PlaybackSnapshot
  private voices = DEFAULT_VOICES
  private catalog?: Promise<VoiceInfo[]>
  private previewButton?: HTMLButtonElement
  private current?: Panel
  private revision = 0

  constructor(actions: Actions) {
    this.actions = actions
    Object.assign(this.host.style, { bottom: '28px', left: '50%', transform: 'translateX(-50%)' })
    this.root.innerHTML = `<style>${css}</style>
      <div class="stage">
        <div class="shell" role="group" aria-label="Read2Me">
          <button class="back skip extra" aria-label="Back 10 seconds">${icon('back')}</button>
          <button class="primary"></button>
          <button class="listen">Listen<span></span></button>
          <button class="forward skip extra" aria-label="Forward 10 seconds">${icon('forward')}</button>
          <span class="time extra"></span><i class="rule extra"></i>
          <button class="speed extra" aria-expanded="false"></button>
          <button class="voice extra" aria-expanded="false"></button>
          <button class="close extra" aria-label="Dismiss player">${icon('close')}</button>
        </div>
        <section class="panel" hidden></section>
        <div class="engine-progress" role="status" hidden></div>
      </div>`
    this.stage = this.root.querySelector('.stage')!
    this.panel = this.root.querySelector('.panel')!
    this.primary = this.button('.primary')
    this.voice = this.button('.voice')
    this.speed = this.button('.speed')
    this.time = this.root.querySelector('.time')!
    this.listen = this.root.querySelector('.listen span')!
    this.stage.onmousedown = e => {
      if ((e.target as Element).closest('button')) e.preventDefault()
    }
    this.primary.onclick = this.button('.listen').onclick = () => {
      this.closePanel()
      actions.toggle()
    }
    this.button('.close').onclick = actions.close
    this.button('.back').onclick = () => actions.seek(-10)
    this.button('.forward').onclick = () => actions.seek(10)
    this.speed.onclick = () => this.current === 'speed' ? this.closePanel() : this.openSpeed()
    this.voice.onclick = () => {
      if (this.current === 'voice' || this.current === 'lock') this.closePanel()
      else if (isReading(this.snapshot.status)) this.openLock()
      else void this.openVoices()
    }
  }

  private button(selector: string): HTMLButtonElement {
    return this.root.querySelector<HTMLButtonElement>(selector)!
  }

  isVisible(): boolean {
    return this.host.isConnected
  }

  show(snapshot: PlaybackSnapshot, estimatedSeconds: number, anchor = document.body): void {
    this.stage.classList.toggle('dark', isDarkBackground(anchor ?? document.documentElement))
    if (!this.isVisible()) {
      document.documentElement.append(this.host)
      document.addEventListener('pointerdown', this.outside, true)
      document.addEventListener('keydown', this.escape, true)
    }
    this.render(snapshot, estimatedSeconds)
  }

  hide(): void {
    this.closePanel()
    this.host.remove()
    document.removeEventListener('pointerdown', this.outside, true)
    document.removeEventListener('keydown', this.escape, true)
  }

  render(snapshot: PlaybackSnapshot, estimatedSeconds: number): void {
    if (!this.isVisible()) return
    const previous = this.snapshot
    this.snapshot = snapshot
    const { status, speed, remainingSeconds } = snapshot
    const active = isReading(status)
    if (active && (this.current === 'voice' || this.current === 'offline')) this.closePanel()
    if (!active && this.current === 'lock') this.closePanel()
    if (previous?.status !== status) {
      this.progress('')
      this.stage.classList.toggle('active', active)
      const loading = status === 'loading'
      const playing = status === 'playing'
      const label = loading ? 'Loading' : playing ? 'Pause' : 'Play'
      this.primary.disabled = loading
      this.primary.innerHTML = loading ? spinner : icon(playing ? 'pause' : 'play')
      this.primary.setAttribute('aria-label', label)
      this.primary.title = label + (/Mac/.test(navigator.platform) ? ' ⌃⌘P' : ' Ctrl+Shift+P')
      this.button('.back').disabled = this.button('.forward').disabled = !active
    }
    if (previous?.status !== status || previous?.voice !== snapshot.voice) this.updateVoice()
    if (previous?.speed !== speed) {
      this.speed.textContent = speedLabel(speed)
      this.speed.setAttribute('aria-label', 'Reading speed ' + speedLabel(speed))
    }
    const label = timeLabel(active ? remainingSeconds : estimatedSeconds, active)
    const timeChanged = this.time.textContent !== label
    if (timeChanged) {
      this.time.textContent = label
      this.listen.textContent = label ? '· ' + label : ''
    }
    if (this.current === 'speed' && (timeChanged || previous?.speed !== speed)) this.updateSpeed()
  }

  progress(status: string): void {
    const notice = this.root.querySelector<HTMLElement>('.engine-progress')!
    const visible = this.snapshot?.engineMode === 'browser' &&
      (this.snapshot.status === 'loading' || this.previewButton)
    notice.textContent = visible ? status : ''
    notice.hidden = !notice.textContent
  }

  private updateVoice(): void {
    const locked = isReading(this.snapshot.status)
    const name = this.voices.find(v => v.id === this.snapshot.voice)?.name ?? this.snapshot.voice
    this.voice.innerHTML = icon(locked ? 'lock' : 'wave')
    this.voice.append(name)
    this.voice.setAttribute('aria-label', 'Voice, ' + name + (locked ? ', locked' : ''))
  }

  private outside = (event: Event) => {
    if (this.current && !event.composedPath().includes(this.host)) this.closePanel()
  }

  private escape = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && this.current) {
      event.stopPropagation()
      this.closePanel()
    }
  }

  closePanel(): void {
    this.revision++
    this.stopSample()
    this.current = undefined
    this.panel.hidden = true
    this.panel.replaceChildren()
    this.stage.classList.remove('open')
    this.speed.setAttribute('aria-expanded', 'false')
    this.voice.setAttribute('aria-expanded', 'false')
  }

  private open(type: Panel, html: string): void {
    this.closePanel()
    this.current = type
    this.stage.classList.add('open')
    this.speed.setAttribute('aria-expanded', String(type === 'speed'))
    this.voice.setAttribute('aria-expanded', String(type === 'voice' || type === 'lock'))
    this.panel.innerHTML = html
    this.panel.hidden = false
  }

  private openSpeed(): void {
    const presets = [0.8, 1, 1.2, 1.5, 2].map(rate =>
      `<button data-rate="${rate}">${speedLabel(rate)}</button>`).join('')
    this.open('speed', `
      <div class="panel-head"><h3>Reading speed</h3><small></small></div>
      <div class="presets">${presets}</div>
      <div class="steps"><button aria-label="Decrease speed">−</button><output></output>
        <button aria-label="Increase speed">+</button></div>`)
    this.panel.querySelectorAll<HTMLButtonElement>('[data-rate]').forEach(button => {
      button.onclick = () => this.actions.setSpeed(Number(button.dataset.rate))
    })
    this.button('.steps button:first-child').onclick = () => this.actions.setSpeed(this.snapshot.speed - 0.1)
    this.button('.steps button:last-child').onclick = () => this.actions.setSpeed(this.snapshot.speed + 0.1)
    this.updateSpeed()
  }

  private updateSpeed(): void {
    const { speed } = this.snapshot
    this.panel.querySelector('small')!.textContent = this.time.textContent ? this.time.textContent + ' left' : '0.5× – 2.5×'
    this.panel.querySelector('output')!.textContent = speedLabel(speed)
    this.panel.querySelectorAll<HTMLButtonElement>('[data-rate]').forEach(button => {
      const selected = Number(button.dataset.rate) === speed
      button.classList.toggle('choice', selected)
      button.setAttribute('aria-pressed', String(selected))
    })
    this.button('.steps button:first-child').disabled = speed <= 0.5
    this.button('.steps button:last-child').disabled = speed >= 2.5
  }

  private openLock(): void {
    this.open('lock', `
      <div class="message">${icon('lock')}Stop reading to change voice</div>
      <div class="actions"><button class="keep">Keep reading</button>
        <button class="choice">Stop &amp; switch</button></div>`)
    this.button('.keep').onclick = () => this.closePanel()
    this.button('.choice').onclick = () => {
      this.actions.stop()
      void this.openVoices()
    }
  }

  private switchEngine(mode: EngineMode): void {
    this.closePanel()
    this.catalog = undefined
    this.voices = DEFAULT_VOICES
    this.actions.setEngineMode(mode)
    if (mode === 'browser' && !this.voices.some(v => v.id === this.snapshot.voice)) {
      this.actions.setVoice(this.voices[0].id)
    }
    this.updateVoice()
    void this.openVoices()
  }

  private async openVoices(fallback = false): Promise<void> {
    this.open('voice', `
      <div class="panel-head"><h3>Voice</h3><small>Kokoro · English (US)</small></div>
      <div class="presets engines" role="group" aria-label="Speech engine">
        <button data-engine="browser">Browser (Built-in)</button>
        <button data-engine="server">Local Server</button>
      </div>
      <div class="rows"></div><div class="sample">${VOICE_SAMPLE_TEXT}</div>`)
    for (const mode of ['browser', 'server'] as const) {
      const button = this.button(`[data-engine="${mode}"]`)
      const selected = mode === this.snapshot.engineMode
      button.classList.toggle('choice', selected)
      button.setAttribute('aria-pressed', String(selected))
      if (!selected) button.onclick = () => this.switchEngine(mode)
    }
    const revision = this.revision
    if (!fallback) {
      try {
        this.catalog ??= this.actions.loadVoices()
        const voices = await this.catalog
        if (revision !== this.revision) return
        this.voices = voices
        this.updateVoice()
      } catch (error) {
        if (revision !== this.revision) return
        this.catalog = undefined
        if (isOffline(error)) {
          this.offline(() => void this.openVoices())
          return
        }
      }
    }
    const rows = this.panel.querySelector('.rows')!
    for (const { id, name, description } of this.voices) {
      const row = document.createElement('div')
      row.className = 'voice-row'
      const selected = id === this.snapshot.voice
      row.innerHTML = `<button class="pick" aria-pressed="${selected}">
        <span><small></small></span>${selected ? icon('check') : ''}</button>
        <button class="preview">${icon('play')}</button>`
      row.querySelector('span')!.prepend(name)
      row.querySelector('small')!.textContent = description
      const pick = row.querySelector('button')!
      pick.title = id
      pick.onclick = () => {
        this.closePanel()
        this.actions.setVoice(id)
      }
      const preview = row.querySelector<HTMLButtonElement>('.preview')!
      preview.dataset.voice = id
      preview.setAttribute('aria-label', 'Preview ' + name)
      preview.onclick = () => void this.sample(id, preview)
      rows.append(row)
    }
  }

  private stopSample(): void {
    const button = this.previewButton
    if (!button) return
    this.previewButton = undefined
    this.progress('')
    this.actions.stopPreview()
    button.classList.remove('playing')
    button.innerHTML = icon('play')
    button.setAttribute('aria-label', 'Preview ' + this.voices.find(v => v.id === button.dataset.voice)?.name)
  }

  private async sample(id: string, button: HTMLButtonElement): Promise<void> {
    const previous = this.previewButton
    this.stopSample()
    if (previous === button) return
    this.previewButton = button
    const revision = ++this.revision
    button.innerHTML = spinner
    button.setAttribute('aria-label', 'Stop preview')
    try {
      await this.actions.preview(id, () => {
        if (this.revision === revision) this.stopSample()
      })
      if (this.previewButton !== button || this.revision !== revision) return
      button.classList.add('playing')
      button.innerHTML = '<span class="eq"><i></i><i></i><i></i></span>' + icon('stop')
    } catch (error) {
      if (this.previewButton !== button || this.revision !== revision) return
      this.stopSample()
      if (isOffline(error)) {
        this.offline(async () => {
          await this.openVoices(true)
          const retry = Array.from(this.panel.querySelectorAll<HTMLButtonElement>('.preview'))
            .find(el => el.dataset.voice === id)
          retry?.click()
        })
      } else {
        const message = this.snapshot.engineMode === 'browser' && error instanceof Error
          ? error.message : 'Voice preview failed'
        this.actions.notice(message)
      }
    }
  }

  offline(retry: () => void): void {
    this.open('offline', `
      <div class="message">${icon('offline')}Local TTS server offline</div>
      <div class="actions"><button class="copy">${icon('copy')}make dev-server</button>
        <button class="choice">Retry</button></div>
      <button class="fallback">Switch to Browser (Built-in)</button>`)
    const copy = this.button('.copy')
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText('make dev-server')
        copy.textContent = 'Copied'
      } catch {
        this.actions.notice('Run make dev-server in your terminal')
      }
    }
    this.button('.fallback').onclick = () => this.switchEngine('browser')
    this.button('.choice').onclick = () => {
      this.closePanel()
      retry()
    }
  }
}

function isOffline(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'kind' in error && error.kind === 'server-unreachable'
}
