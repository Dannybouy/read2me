import { afterEach, expect, it, vi } from 'vitest'
import { debugWordMessage, fetchVoicesRequest, synthesizeRequest, synthesizeResult } from './messages.ts'
import { DEFAULT_SETTINGS, DEFAULT_VOICES } from './settings.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

async function setup() {
  const register = vi.fn()
  const createDocument = vi.fn(async () => {})
  const getContexts = vi.fn().mockResolvedValue([])
  const result = synthesizeResult(new ArrayBuffer(44))
  const sendMessage = vi.fn().mockResolvedValue(result)
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('chrome', {
    runtime: {
      getURL: (path: string) => 'chrome-extension://test/' + path,
      getContexts, ContextType: { OFFSCREEN_DOCUMENT: 'OFFSCREEN_DOCUMENT' },
      sendMessage, onMessage: { addListener: register },
    },
    storage: { local: { get: async () => DEFAULT_SETTINGS } },
    offscreen: { createDocument, Reason: { WORKERS: 'WORKERS' } },
    action: { onClicked: { addListener: vi.fn() } },
    commands: { onCommand: { addListener: vi.fn() } },
  })
  await import('./background.ts')
  const dispatch = (message: unknown) => new Promise(resolve => {
    if (!register.mock.calls[0][0](message, { tab: { id: 42 } }, resolve)) resolve(undefined)
  })
  return { dispatch, createDocument, getContexts, result, sendMessage, fetch }
}

it('serves seven browser voices without starting the engine or contacting localhost', async () => {
  const { dispatch, createDocument, fetch } = await setup()
  expect(await dispatch(fetchVoicesRequest())).toEqual({
    type: 'fetch-voices-result', defaultVoice: 'af_heart', voices: DEFAULT_VOICES,
  })
  await dispatch(debugWordMessage('hello'))
  expect(DEFAULT_VOICES).toHaveLength(7)
  expect(createDocument).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
})

it('shares lazy creation across requests and reuses an existing document', async () => {
  const { dispatch, getContexts, createDocument, result, sendMessage, fetch } = await setup()
  const request = synthesizeRequest('one', { engineMode: 'browser' })
  expect(await Promise.all([dispatch(request), dispatch(synthesizeRequest('two'))])).toEqual([result, result])
  expect(createDocument).toHaveBeenCalledWith({
    url: 'chrome-extension://test/offscreen.html', reasons: ['WORKERS'], justification: expect.any(String),
  })
  expect(sendMessage).toHaveBeenCalledWith({ type: 'offscreen-synthesize', request, tabId: 42 })
  getContexts.mockResolvedValue([{}])
  await dispatch(request)
  expect(getContexts).toHaveBeenCalledTimes(2)
  expect(createDocument).toHaveBeenCalledOnce()
  expect(fetch).not.toHaveBeenCalled()
})
