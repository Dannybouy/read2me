import { afterEach, expect, it, vi } from 'vitest'
import { synthesizeRequest, synthesizeResult } from './messages.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('serializes prefetch, recovers after failure and releases the idle worker', async () => {
  vi.useFakeTimers()
  const register = vi.fn()
  const post = vi.fn()
  const terminate = vi.fn()
  const workers: FakeWorker[] = []
  class FakeWorker {
    constructor() { workers.push(this) }
    postMessage = post
    terminate = terminate
    onmessage!: (event: { data: unknown }) => void
  }
  vi.stubGlobal('Worker', FakeWorker)
  vi.stubGlobal('chrome', { runtime: {
    onMessage: { addListener: register }, getURL: (path: string) => 'chrome-extension://test/' + path,
    sendMessage: vi.fn().mockResolvedValue(undefined),
  } })
  await import('./offscreen.ts')
  const dispatch = (text: string) => new Promise(resolve => {
    const msg = { type: 'offscreen-synthesize', request: synthesizeRequest(text), tabId: 7 }
    expect(register.mock.calls[0][0](msg, {}, resolve)).toBe(true)
  })
  const first = dispatch('hello')
  const second = dispatch('world')
  const third = dispatch('again')
  await vi.advanceTimersByTimeAsync(0)
  expect(post).toHaveBeenCalledOnce()
  const result = synthesizeResult(new ArrayBuffer(50))
  workers[0].onmessage({ data: result })
  expect(await first).toBe(result)
  await vi.advanceTimersByTimeAsync(0)
  expect(post).toHaveBeenCalledTimes(2)
  workers[0].onmessage({ data: { type: 'synthesize-error', message: 'failed' } })
  expect(await second).toMatchObject({ type: 'synthesize-error', message: 'failed' })
  await vi.advanceTimersByTimeAsync(0)
  expect(post).toHaveBeenCalledTimes(3)
  workers[1].onmessage({ data: result })
  expect(await third).toBe(result)
  await vi.advanceTimersByTimeAsync(300_000)
  expect(terminate).toHaveBeenCalledTimes(2)
})
