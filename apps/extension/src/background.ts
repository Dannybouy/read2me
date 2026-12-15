import {
  isDebugWordMessage,
  isSynthesizeRequest,
  selectionReadingCommand,
  synthesizeError,
  synthesizeResult,
  toggleTestbarCommand,
} from './messages.ts'
import {
  sendDebugWord,
  ServerUnreachableError,
  SynthesisFailedError,
  synthesizeSelectionWithTimings,
} from './tts.ts'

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
  void sendToTabWithAutoInject(tab.id, toggleTestbarCommand())
})

chrome.commands.onCommand.addListener((command) => {
  if (command !== SPEAK_SELECTION_COMMAND) return
  void sendToActiveTab(selectionReadingCommand())
})

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  // TEMPORARY DEBUG TRANSCRIPT (safe to delete later)
  if (isDebugWordMessage(message)) {
    void sendDebugWord({
      word: message.word,
      newBlock: message.newBlock,
      done: message.done,
    })
    return
  }

  if (!isSynthesizeRequest(message)) return

  void synthesizeSelectionWithTimings(message.text)
    .then(({ audio, timings }) => {
      sendResponse(synthesizeResult(audio, timings))
    })
    .catch((error: unknown) => {
      if (
        error instanceof ServerUnreachableError ||
        error instanceof SynthesisFailedError
      ) {
        sendResponse(synthesizeError(error.kind, error.message))
        return
      }
      console.error('Read2Me: /tts failed', error)
      sendResponse(synthesizeError('synthesis-failed', 'Synthesis failed'))
    })

  return true
})
