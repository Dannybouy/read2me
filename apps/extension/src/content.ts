import {
  isSelectionReadingCommand,
  isSynthesizeError,
  isSynthesizeResult,
  synthesizeRequest,
} from './messages.ts'
import { showNotice } from './notice.ts'
import { playAudioBuffer } from './player.ts'
import { selectionForSpeech } from './selection.ts'

chrome.runtime.onMessage.addListener((message) => {
  if (!isSelectionReadingCommand(message)) return

  const text = selectionForSpeech(window.getSelection()?.toString() ?? '')
  if (text === null) {
    showNotice('Nothing selected')
    return
  }

  chrome.runtime.sendMessage(synthesizeRequest(text), (response: unknown) => {
    if (chrome.runtime.lastError) {
      showNotice('Could not speak selection')
      return
    }
    if (isSynthesizeError(response)) {
      showNotice(response.message)
      return
    }
    if (!isSynthesizeResult(response)) {
      showNotice('Could not speak selection')
      return
    }

    void (async () => {
      const audioContext = new AudioContext()
      if (audioContext.state === 'suspended') {
        await audioContext.resume()
      }
      await playAudioBuffer(response.audio, audioContext)
    })()
  })
})
