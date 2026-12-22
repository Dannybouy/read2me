import { afterEach, expect, it, vi } from 'vitest'
import { DEBUG_WORD_URL, TTS_URL, VOICES_URL } from './tts.ts'
import { DEFAULT_VOICES } from './settings.ts'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  delete (globalThis as Record<string, unknown>).__read2meContentInitialized
})

it('routes commands through the worker, retries offline speech and resets dismissal on navigation', async () => {
  vi.useFakeTimers()
  document.body.innerHTML = '<article>' + ('<p>' + 'Hello '.repeat(60) + '</p>').repeat(3) + '</article>'
  const capsule = () => document.querySelector('[data-read2me-ui="miniplayer"]')?.shadowRoot
  const listeners: Array<(msg: unknown, sender: object, respond: (value?: unknown) => void) => boolean> = []
  const dispatch = (index: number, msg: unknown) => new Promise(resolve => {
    if (!listeners[index]!(msg, {}, resolve)) resolve(undefined)
  })
  const command = vi.fn()
  const toolbar = vi.fn()
  const settings = { speed: 1.4, voice: 'af_bella' }
  vi.stubGlobal('chrome', {
    storage: { local: { get: async () => ({ ...settings, engineMode: 'server' }) } },
    runtime: {
      id: 'read2me',
      onMessage: { addListener: (listener: typeof listeners[number]) => listeners.push(listener) },
      sendMessage: (msg: unknown) => dispatch(0, msg),
    },
    commands: { onCommand: { addListener: command } },
    action: { onClicked: { addListener: toolbar } },
    tabs: { query: async () => [{ id: 1 }], sendMessage: (_id: number, msg: unknown) => dispatch(1, msg) },
  })
  const stop = vi.fn()
  vi.stubGlobal('AudioContext', class {
    state = 'running'
    currentTime = 0
    async decodeAudioData() { return { duration: 10 } }
    createBufferSource() { return { connect: vi.fn(), start: vi.fn(), stop } }
  })
  let offline = true
  const request = vi.fn(async (url: string, _opts: RequestInit) => {
    if (url === VOICES_URL) return Response.json({ default: 'af_heart', voices: DEFAULT_VOICES })
    if (url === DEBUG_WORD_URL) return new Response(null, { status: 204 })
    if (offline) throw new TypeError('offline')
    return new Response('wav', { headers: {
      'X-Read2Me-Timings': JSON.stringify([{ w: 'Hello', s: 0, e: 0.3, cs: 0, ce: 5 }]),
    } })
  })
  vi.stubGlobal('fetch', request)
  await import('./background.ts')
  await import('./content.ts')
  await vi.advanceTimersByTimeAsync(0)
  expect(capsule()?.querySelector('.voice')?.textContent).toContain('Bella')
  capsule()?.querySelector<HTMLButtonElement>('.close')!.click()
  await vi.advanceTimersByTimeAsync(550)
  expect(capsule()).toBeUndefined()
  location.hash = 'another-article'
  await vi.advanceTimersByTimeAsync(250)
  expect(capsule()).toBeTruthy()
  capsule()!.querySelector<HTMLButtonElement>('.voice')!.click()
  await vi.advanceTimersByTimeAsync(0)
  expect(request).toHaveBeenCalledWith(VOICES_URL, { method: 'GET' })
  toolbar.mock.calls[0][0]({ id: 1 })
  await vi.advanceTimersByTimeAsync(0)
  expect(capsule()).toBeUndefined()
  command.mock.calls[0][0]('toggle-play-pause')
  await vi.advanceTimersByTimeAsync(0)
  expect(capsule()?.textContent).toContain('Local TTS server offline')
  const payload = JSON.parse(String(request.mock.calls.find(([url]) => url === TTS_URL)![1].body))
  expect(payload).toMatchObject(settings)
  offline = false
  capsule()!.querySelector<HTMLButtonElement>('.choice')!.click()
  await vi.advanceTimersByTimeAsync(0)
  expect(capsule()?.querySelector('.primary')?.getAttribute('aria-label')).toBe('Pause')
  expect(request).toHaveBeenCalledWith(DEBUG_WORD_URL, expect.objectContaining({
    body: JSON.stringify({ word: 'Hello', new_block: true, done: false }),
  }))
  const range = document.createRange()
  const node = document.querySelector('p')!.firstChild!
  range.setStart(node, 0)
  range.setEnd(node, 5)
  window.getSelection()!.addRange(range)
  command.mock.calls[0][0]('speak-selection')
  await vi.advanceTimersByTimeAsync(0)
  expect(request).toHaveBeenCalledWith(TTS_URL, expect.objectContaining({
    body: JSON.stringify({ text: 'Hello', voice: settings.voice, speed: settings.speed }),
  }))
  capsule()!.querySelector<HTMLButtonElement>('.close')!.click()
  expect(stop).toHaveBeenCalledTimes(2)
  expect(document.querySelector('[data-read2me-ui]')).toBeNull()
})
