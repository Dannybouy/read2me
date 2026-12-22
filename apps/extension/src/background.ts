import {
  type FetchVoicesRequest,
  type OffscreenRequest,
  type SynthesizeRequest,
  isEngineProgress,
  isSynthesizeError,
  isSynthesizeResult,
  fetchVoicesError,
  fetchVoicesResult,
  isFetchVoicesRequest,
  togglePlayPauseCommand,
  isDebugWordMessage,
  isSynthesizeRequest,
  selectionReadingCommand,
  synthesizeError,
  synthesizeResult,
  togglePlayerCommand,
} from './messages.ts'
import {
  fetchVoices,
  sendDebugWord,
  ServerUnreachableError,
  SynthesisFailedError,
  synthesizeSelectionWithTimings,
} from './tts.ts'
import { DEFAULT_SETTINGS, DEFAULT_VOICES, loadSettings } from './settings.ts'

export const SPEAK_SELECTION_COMMAND = 'speak-selection'

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function injectContentScript(tabId: number): Promise<boolean> {
  const files = chrome.runtime.getManifest().content_scripts?.[0]?.js
  if (!files || files.length === 0) return false
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files })
    return true
  } catch (error: unknown) {
    console.warn('Read2Me: could not inject content script into tab', tabId, error)
    return false
  }
}

async function sendToTabWithAutoInject(tabId: number, message: unknown): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, message)
    return
  } catch {
    // Likely an already-open tab loaded before the extension — inject once and retry.
  }

  const injected = await injectContentScript(tabId)
  if (!injected) return

  // CRXJS content script loader uses dynamic import(); retry briefly until registered.
  for (const delayMs of [50, 150, 300]) {
    await sleep(delayMs)
    try {
      await chrome.tabs.sendMessage(tabId, message)
      return
    } catch {
      // Keep retrying up to the brief window above.
    }
  }
}

async function sendToActiveTab(message: unknown): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  if (tab?.id == null) return
  await sendToTabWithAutoInject(tab.id, message)
}

chrome.action.onClicked.addListener((tab) => {
  if (tab.id == null) return
  void sendToTabWithAutoInject(tab.id, togglePlayerCommand())
})

chrome.commands.onCommand.addListener((command) => {
  if (command === SPEAK_SELECTION_COMMAND) void sendToActiveTab(selectionReadingCommand())
  if (command === 'toggle-play-pause') void sendToActiveTab(togglePlayPauseCommand())
})

let creating: Promise<void> | undefined

async function ensureOffscreen(): Promise<void> {
  const url = chrome.runtime.getURL('offscreen.html')
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [url],
  })
  if (!contexts.length) {
    await chrome.offscreen.createDocument({
      url,
      reasons: [chrome.offscreen.Reason.WORKERS],
      justification: 'Run the local Kokoro speech model in a dedicated worker',
    })
  }
}

async function route(message: FetchVoicesRequest | SynthesizeRequest, tabId?: number) {
  const engine = message.engineMode ?? (await loadSettings()).engineMode
  if (isFetchVoicesRequest(message)) {
    if (engine === 'browser') return fetchVoicesResult(DEFAULT_SETTINGS.voice, DEFAULT_VOICES)
    const { defaultVoice, voices } = await fetchVoices()
    return fetchVoicesResult(defaultVoice, voices)
  }

  if (engine === 'server') {
    const { audio, timings } = await synthesizeSelectionWithTimings(message.text, {
      voice: message.voice, speed: message.speed,
    })
    return synthesizeResult(audio, timings)
  }

  creating ??= ensureOffscreen().finally(() => { creating = undefined })
  await creating
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'offscreen-synthesize', request: message, tabId,
  } satisfies OffscreenRequest)
  if (isSynthesizeResult(response) || isSynthesizeError(response)) return response
  return synthesizeError('synthesis-failed', 'Browser engine unavailable')
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (isEngineProgress(message)) {
    if (sender.url === chrome.runtime.getURL('offscreen.html')) {
      void chrome.tabs.sendMessage(message.tabId, message).catch(() => {})
    }
    return
  }

  if (isDebugWordMessage(message)) {
    void loadSettings().then(({ engineMode }) => {
      if (engineMode === 'server') void sendDebugWord(message)
    })
    return
  }

  if (!isFetchVoicesRequest(message) && !isSynthesizeRequest(message)) return

  route(message, sender.tab?.id).then(sendResponse, (error: unknown) => {
    const buildError = isFetchVoicesRequest(message) ? fetchVoicesError : synthesizeError
    if (error instanceof ServerUnreachableError || error instanceof SynthesisFailedError) {
      sendResponse(buildError(error.kind, error.message))
    } else {
      console.error('Read2Me engine failed', error)
      sendResponse(buildError('synthesis-failed'))
    }
  })
  return true
})
