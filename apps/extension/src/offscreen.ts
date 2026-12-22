import {
  isOffscreenRequest, synthesizeError,
  type EngineProgress, type OffscreenRequest, type SynthesizeError, type SynthesizeResult,
} from './messages.ts'

let worker: Worker | undefined
let idleTimer: number
let queue = Promise.resolve()

function unload() {
  worker?.terminate()
  worker = undefined
}

function synthesize({ request, tabId }: OffscreenRequest) {
  window.clearTimeout(idleTimer)
  const progress = (status: string) => {
    if (tabId === undefined) return
    void chrome.runtime.sendMessage({ type: 'engine-progress', tabId, status } satisfies EngineProgress)
      .catch(() => {})
  }
  // Keep the service worker awake during long downloads or shader compilation.
  const heartbeat = window.setInterval(() => {
    void chrome.runtime.sendMessage({ type: 'engine-busy' }).catch(() => {})
  }, 20_000)
  return new Promise<SynthesizeResult | SynthesizeError>((resolve, reject) => {
    worker ??= new Worker(new URL('./kokoro.worker.ts', import.meta.url), { type: 'module' })
    worker.onerror = event => reject(new Error(event.message || 'Browser engine failed to load'))
    worker.onmessageerror = () => reject(new Error('Invalid speech response'))
    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') progress(data.status)
      else if (data.type === 'synthesize-error') reject(new Error(data.message))
      else resolve(data)
    }
    worker.postMessage({ request, wasmPaths: chrome.runtime.getURL('ort/') })
  }).finally(() => {
    window.clearInterval(heartbeat)
    progress('')
    idleTimer = window.setTimeout(unload, 5 * 60_000)
  })
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.tab || !isOffscreenRequest(message)) return
  // One active request per ONNX session, including prefetch and other tabs.
  queue = queue.then(() => synthesize(message)).then(respond, error => {
    unload()
    respond(synthesizeError('synthesis-failed', error.message))
  })
  return true
})
