import type { DeviceKind, DtypeKind, WordTiming, WorkerRequest, WorkerResponse } from './types.ts'

const PRESETS: Record<string, string> = {
  short:
    'Read2Me runs Kokoro eighty-two million locally inside your browser, with zero cloud calls and instant word highlighting.',
  article:
    'Local-first software is having a quiet renaissance. For years, natural speech synthesis meant shipping every paragraph you read to a remote server and paying a monthly subscription. Modern lightweight neural models change that equation: if an 82-million-parameter voice model can run right on your laptop GPU inside Chrome, you get private, offline read-aloud with a single click.',
  tricky:
    'In 2026, Dr. Sarah Chen tested Kokoro-82M at 1.25x speed on an Apple M1 laptop — spending $0.00 on cloud GPUs! Even contractions like "don\'t", "we\'re", and hyphenated terms like "real-time" or "local-first" should stay tightly synced with the spoken audio.',
}

const el = {
  pillWebgpu: document.getElementById('pill-webgpu') as HTMLSpanElement,
  pillCoi: document.getElementById('pill-coi') as HTMLSpanElement,
  pillLocal: document.getElementById('pill-local') as HTMLSpanElement,
  device: document.getElementById('device') as HTMLSelectElement,
  dtype: document.getElementById('dtype') as HTMLSelectElement,
  voice: document.getElementById('voice') as HTMLSelectElement,
  speed: document.getElementById('speed') as HTMLInputElement,
  speedValue: document.getElementById('speed-value') as HTMLElement,
  btnLoad: document.getElementById('btn-load') as HTMLButtonElement,
  btnSpeak: document.getElementById('btn-speak') as HTMLButtonElement,
  btnSpeakLocal: document.getElementById('btn-speak-local') as HTMLButtonElement,
  btnStop: document.getElementById('btn-stop') as HTMLButtonElement,
  btnClearLog: document.getElementById('btn-clear-log') as HTMLButtonElement,
  statusText: document.getElementById('status-text') as HTMLSpanElement,
  progressWrap: document.getElementById('progress-wrap') as HTMLDivElement,
  progressFile: document.getElementById('progress-file') as HTMLSpanElement,
  progressPct: document.getElementById('progress-pct') as HTMLSpanElement,
  progressFill: document.getElementById('progress-fill') as HTMLDivElement,
  metricLoad: document.getElementById('metric-load') as HTMLElement,
  metricLoadSub: document.getElementById('metric-load-sub') as HTMLElement,
  metricSynth: document.getElementById('metric-synth') as HTMLElement,
  metricAudioDur: document.getElementById('metric-audio-dur') as HTMLElement,
  metricRtf: document.getElementById('metric-rtf') as HTMLElement,
  metricRtfSub: document.getElementById('metric-rtf-sub') as HTMLElement,
  metricWords: document.getElementById('metric-words') as HTMLElement,
  metricWordsSub: document.getElementById('metric-words-sub') as HTMLElement,
  inputText: document.getElementById('input-text') as HTMLTextAreaElement,
  highlightStage: document.getElementById('highlight-stage') as HTMLDivElement,
  playbackBadge: document.getElementById('playback-badge') as HTMLSpanElement,
  debugLine: document.getElementById('debug-line') as HTMLDivElement,
  runLogBody: document.getElementById('run-log-body') as HTMLTableSectionElement,
}

const worker = new Worker(new URL('./tts.worker.ts', import.meta.url), { type: 'module' })

let loadedConfig: { device: DeviceKind; dtype: DtypeKind } | null = null
let isBusy = false
let nextRequestId = 1
let activeRequestId = 0
let localServerOnline = false

let audioCtx: AudioContext | null = null
let activeSource: AudioBufferSourceNode | null = null
let rafId: number | null = null
let currentWordSpans: HTMLSpanElement[] = []
let currentTimings: WordTiming[] = []
let currentText = ''

function sendWorker(msg: WorkerRequest): void {
  worker.postMessage(msg)
}

function setStatus(text: string): void {
  el.statusText.textContent = text
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function updateButtons(): void {
  el.btnLoad.disabled = isBusy
  el.btnSpeak.disabled = isBusy || !loadedConfig
  el.btnSpeakLocal.disabled = isBusy || !localServerOnline
  el.btnStop.disabled = !activeSource
}

function stopPlayback(): void {
  if (rafId !== null) {
    cancelAnimationFrame(rafId)
    rafId = null
  }
  if (activeSource) {
    try {
      activeSource.onended = null
      activeSource.stop()
      activeSource.disconnect()
    } catch {
      // Already stopped.
    }
    activeSource = null
  }
  for (const span of currentWordSpans) {
    span.classList.remove('word-active', 'word-spoken')
  }
  el.playbackBadge.textContent = 'Stopped'
  updateButtons()
}

function renderHighlightStage(text: string, timings: WordTiming[]): void {
  el.highlightStage.textContent = ''
  currentWordSpans = []
  currentTimings = timings

  if (timings.length === 0) {
    el.highlightStage.textContent = text
    return
  }

  const frag = document.createDocumentFragment()
  let cursor = 0
  for (const timing of timings) {
    const start = timing.charStart
    const end = timing.charEnd
    if (start < cursor || start < 0 || end > text.length || end <= start) {
      // Keep span array aligned with timings even if an offset cannot be mapped.
      const dummy = document.createElement('span')
      currentWordSpans.push(dummy)
      continue
    }
    if (start > cursor) {
      frag.appendChild(document.createTextNode(text.slice(cursor, start)))
    }
    const span = document.createElement('span')
    span.textContent = text.slice(start, end)
    frag.appendChild(span)
    currentWordSpans.push(span)
    cursor = end
  }
  if (cursor < text.length) {
    frag.appendChild(document.createTextNode(text.slice(cursor)))
  }
  el.highlightStage.appendChild(frag)
}

function playAudioBuffer(buffer: AudioBuffer, text: string, timings: WordTiming[]): void {
  stopPlayback()
  renderHighlightStage(text, timings)

  if (!audioCtx) {
    audioCtx = new AudioContext()
  }
  if (audioCtx.state === 'suspended') {
    void audioCtx.resume()
  }

  const source = audioCtx.createBufferSource()
  source.buffer = buffer
  source.connect(audioCtx.destination)

  const startedAt = audioCtx.currentTime
  let lastActiveIdx = -1

  source.onended = () => {
    if (activeSource === source) {
      stopPlayback()
      el.playbackBadge.textContent = 'Finished'
    }
  }

  activeSource = source
  el.playbackBadge.textContent = 'Playing'
  updateButtons()
  source.start()

  const tick = () => {
    if (!activeSource || !audioCtx) return
    const elapsed = audioCtx.currentTime - startedAt

    let activeIdx = -1
    for (let i = 0; i < currentTimings.length; i++) {
      const t = currentTimings[i]
      if (elapsed >= t.start && elapsed <= t.end + 0.04) {
        activeIdx = i
        break
      }
      if (elapsed > t.end) {
        activeIdx = i
      }
    }

    if (activeIdx !== lastActiveIdx) {
      for (let i = 0; i < currentWordSpans.length; i++) {
        const span = currentWordSpans[i]
        span.classList.toggle('word-active', i === activeIdx)
        span.classList.toggle('word-spoken', i < activeIdx)
      }
      lastActiveIdx = activeIdx
    }

    rafId = requestAnimationFrame(tick)
  }

  rafId = requestAnimationFrame(tick)
}

function appendRunRow(row: {
  backend: string
  dtype: string
  voice: string
  speed: number
  chars: number
  synthMs: number
  durationSec: number
  rtf: number
  wordsTimed: number
}): void {
  const emptyRow = el.runLogBody.querySelector('.empty-row')
  if (emptyRow) emptyRow.remove()

  const tr = document.createElement('tr')
  const rtfClass = row.rtf < 0.5 ? 'good' : row.rtf < 1.0 ? 'warn' : 'bad'
  tr.innerHTML = `
    <td>${row.backend}</td>
    <td><code>${row.dtype}</code></td>
    <td><code>${row.voice}</code></td>
    <td>${row.speed.toFixed(2)}×</td>
    <td>${row.chars}</td>
    <td>${row.synthMs}</td>
    <td>${row.durationSec.toFixed(2)}</td>
    <td class="metric-value ${rtfClass}" style="font-size:13px">${row.rtf.toFixed(2)}×</td>
    <td>${row.wordsTimed}</td>
  `
  el.runLogBody.prepend(tr)
}

function setRtfMetric(rtf: number): void {
  el.metricRtf.textContent = `${rtf.toFixed(2)}×`
  el.metricRtf.classList.remove('good', 'warn', 'bad')
  if (rtf < 0.5) {
    el.metricRtf.classList.add('good')
    el.metricRtfSub.textContent = 'Great — comfortably faster than realtime'
  } else if (rtf < 1.0) {
    el.metricRtf.classList.add('warn')
    el.metricRtfSub.textContent = 'Borderline — faster than realtime, watch CPU/GPU load'
  } else {
    el.metricRtf.classList.add('bad')
    el.metricRtfSub.textContent = 'Too slow for smooth continuous playback'
  }
}

worker.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
  const msg = event.data

  if (msg.type === 'progress') {
    el.progressWrap.classList.remove('hidden')
    const shortFile = msg.file.split('/').slice(-2).join('/')
    const loadedPart =
      typeof msg.loaded === 'number' && typeof msg.total === 'number' && msg.total > 0
        ? ` (${formatMb(msg.loaded)} / ${formatMb(msg.total)})`
        : ''
    el.progressFile.textContent = `${msg.status}: ${shortFile}${loadedPart}`
    if (typeof msg.progress === 'number') {
      const pct = Math.max(0, Math.min(100, Math.round(msg.progress)))
      el.progressPct.textContent = `${pct}%`
      el.progressFill.style.width = `${pct}%`
    }
    return
  }

  if (msg.type === 'loaded') {
    isBusy = false
    loadedConfig = { device: msg.device, dtype: msg.dtype }
    el.progressWrap.classList.add('hidden')
    el.metricLoad.textContent = `${(msg.loadMs / 1000).toFixed(2)}s`
    el.metricLoadSub.textContent =
      msg.downloadedBytes > 1024 * 1024
        ? `${msg.device.toUpperCase()} · ${msg.dtype} · downloaded ~${formatMb(msg.downloadedBytes)}`
        : `${msg.device.toUpperCase()} · ${msg.dtype} · warm cache`
    setStatus(`Ready (${msg.device.toUpperCase()} · ${msg.dtype})`)
    updateButtons()
    return
  }

  if (msg.type === 'synthesized') {
    if (msg.id !== activeRequestId) return
    isBusy = false
    updateButtons()

    el.metricSynth.textContent = `${msg.synthMs} ms`
    el.metricAudioDur.textContent = `Audio: ${msg.durationSec.toFixed(2)}s · G2P: ${msg.phonemizeMs} ms · ${msg.chunkCount} chunk(s)`
    setRtfMetric(msg.rtf)
    el.metricWords.textContent = `${msg.timings.length}`
    el.metricWordsSub.textContent = msg.hasDurations
      ? `Native durations tensor (${msg.outputKeys.join(', ')})`
      : `No durations tensor (${msg.outputKeys.join(', ')})`
    el.debugLine.textContent = `Outputs: [${msg.outputKeys.join(', ')}] · Sample rate: ${msg.sampleRate} Hz · First word: ${
      msg.timings[0] ? `"${msg.timings[0].word}" @ ${msg.timings[0].start}s–${msg.timings[0].end}s` : 'none'
    }`

    if (loadedConfig) {
      appendRunRow({
        backend: `Browser (${loadedConfig.device})`,
        dtype: loadedConfig.dtype,
        voice: el.voice.value,
        speed: Number(el.speed.value),
        chars: currentText.length,
        synthMs: msg.synthMs,
        durationSec: msg.durationSec,
        rtf: msg.rtf,
        wordsTimed: msg.timings.length,
      })
    }

    if (!audioCtx) audioCtx = new AudioContext()
    const audioBuffer = audioCtx.createBuffer(1, msg.audio.length, msg.sampleRate)
    audioBuffer.copyToChannel(new Float32Array(msg.audio), 0)
    playAudioBuffer(audioBuffer, currentText, msg.timings)
    setStatus(`Played ${msg.durationSec.toFixed(2)}s audio (${msg.rtf.toFixed(2)}× RTF)`)
    return
  }

  if (msg.type === 'error') {
    isBusy = false
    el.progressWrap.classList.add('hidden')
    setStatus(`Error: ${msg.message}`)
    el.debugLine.textContent = `Worker error: ${msg.message}`
    updateButtons()
  }
})

async function runLocalServerComparison(): Promise<void> {
  const text = el.inputText.value.trim()
  if (!text) return
  currentText = text
  isBusy = true
  updateButtons()
  setStatus('Synthesizing via local Python server (127.0.0.1:8000)…')

  const t0 = performance.now()
  try {
    const res = await fetch('/local-server/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        voice: el.voice.value,
        speed: Number(el.speed.value),
      }),
    })
    if (!res.ok) {
      throw new Error(`Local server returned ${res.status}`)
    }
    const rawHeader = res.headers.get('X-Read2Me-Timings')
    const wavBytes = await res.arrayBuffer()
    const synthMs = Math.round(performance.now() - t0)

    const timings: WordTiming[] = []
    if (rawHeader) {
      const parsed = JSON.parse(rawHeader) as Array<{
        w: string
        s: number
        e: number
        cs: number
        ce: number
      }>
      for (const item of parsed) {
        timings.push({
          word: item.w,
          start: item.s,
          end: item.e,
          charStart: item.cs,
          charEnd: item.ce,
        })
      }
    }

    if (!audioCtx) audioCtx = new AudioContext()
    const audioBuffer = await audioCtx.decodeAudioData(wavBytes.slice(0))
    const durationSec = audioBuffer.duration
    const rtf = durationSec > 0 ? synthMs / 1000 / durationSec : 0

    el.metricSynth.textContent = `${synthMs} ms`
    el.metricAudioDur.textContent = `Audio: ${durationSec.toFixed(2)}s (Local Python)`
    setRtfMetric(rtf)
    el.metricWords.textContent = `${timings.length}`
    el.metricWordsSub.textContent = 'From X-Read2Me-Timings header'
    el.debugLine.textContent = `Local Python server · ${wavBytes.byteLength} WAV bytes`

    appendRunRow({
      backend: 'Local Python (Kokoro)',
      dtype: 'pytorch',
      voice: el.voice.value,
      speed: Number(el.speed.value),
      chars: text.length,
      synthMs,
      durationSec,
      rtf,
      wordsTimed: timings.length,
    })

    playAudioBuffer(audioBuffer, text, timings)
    setStatus(`Played local Python audio (${rtf.toFixed(2)}× RTF)`)
  } catch (err) {
    setStatus(`Local server error: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    isBusy = false
    updateButtons()
  }
}

async function detectEnvironment(): Promise<void> {
  // 1. WebGPU check
  const nav = navigator as Navigator & {
    gpu?: {
      requestAdapter(): Promise<{
        info?: { vendor?: string; architecture?: string; description?: string }
      } | null>
    }
  }
  if (!nav.gpu) {
    el.pillWebgpu.textContent = 'WebGPU: Unavailable'
    el.pillWebgpu.classList.add('bad')
    el.device.value = 'wasm'
  } else {
    try {
      const adapter = await nav.gpu.requestAdapter()
      if (adapter) {
        const label =
          adapter.info?.description ||
          [adapter.info?.vendor, adapter.info?.architecture].filter(Boolean).join(' ') ||
          'Ready'
        el.pillWebgpu.textContent = `WebGPU: ${label}`
        el.pillWebgpu.classList.add('ok')
      } else {
        el.pillWebgpu.textContent = 'WebGPU: No adapter'
        el.pillWebgpu.classList.add('warn')
        el.device.value = 'wasm'
      }
    } catch {
      el.pillWebgpu.textContent = 'WebGPU: Error'
      el.pillWebgpu.classList.add('bad')
    }
  }

  // 2. Cross-Origin Isolation check (multi-threaded WASM)
  if (window.crossOriginIsolated) {
    el.pillCoi.textContent = 'SharedArrayBuffer: Enabled'
    el.pillCoi.classList.add('ok')
  } else {
    el.pillCoi.textContent = 'SharedArrayBuffer: Off (1-thread WASM)'
    el.pillCoi.classList.add('warn')
  }

  // 3. Optional local Python server check (for A/B comparison)
  try {
    const res = await fetch('/local-server/health')
    if (res.ok) {
      localServerOnline = true
      el.pillLocal.textContent = 'Local Python Server: Online'
      el.pillLocal.classList.add('ok')
    } else {
      throw new Error('not ok')
    }
  } catch {
    localServerOnline = false
    el.pillLocal.textContent = 'Local Python Server: Offline (optional)'
  }
  updateButtons()
}

// Wire controls
el.inputText.value = PRESETS.article

document.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const key = btn.dataset.preset
    if (key && PRESETS[key]) {
      el.inputText.value = PRESETS[key]
    }
  })
})

el.speed.addEventListener('input', () => {
  el.speedValue.textContent = `${Number(el.speed.value).toFixed(2)}×`
})

el.btnLoad.addEventListener('click', () => {
  stopPlayback()
  isBusy = true
  updateButtons()
  const device = el.device.value as DeviceKind
  const dtype = el.dtype.value as DtypeKind
  setStatus(`Loading ${device.toUpperCase()} (${dtype})…`)
  el.progressWrap.classList.remove('hidden')
  el.progressFile.textContent = 'Connecting to Hugging Face Hub…'
  el.progressPct.textContent = '0%'
  el.progressFill.style.width = '0%'
  sendWorker({ type: 'load', device, dtype })
})

el.btnSpeak.addEventListener('click', () => {
  const text = el.inputText.value.trim()
  if (!text) return
  stopPlayback()
  currentText = text
  isBusy = true
  activeRequestId = nextRequestId++
  updateButtons()
  setStatus(`Synthesizing on ${loadedConfig?.device.toUpperCase()} (${loadedConfig?.dtype})…`)
  sendWorker({
    type: 'synthesize',
    id: activeRequestId,
    text,
    voice: el.voice.value,
    speed: Number(el.speed.value),
  })
})

el.btnSpeakLocal.addEventListener('click', () => {
  void runLocalServerComparison()
})

el.btnStop.addEventListener('click', () => {
  stopPlayback()
  setStatus('Stopped')
})

el.btnClearLog.addEventListener('click', () => {
  el.runLogBody.innerHTML = '<tr class="empty-row"><td colspan="9">No runs yet.</td></tr>'
})

void detectEnvironment()
