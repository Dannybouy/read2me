import {
  isSelectionReadingCommand,
  isSynthesizeResult,
  synthesizeRequest,
} from './messages.ts'
import { playAudioBuffer } from './player.ts'

chrome.runtime.onMessage.addListener((message) => {
  if (!isSelectionReadingCommand(message)) return

  const text = window.getSelection()?.toString() ?? ''
  if (!text.trim()) return

  chrome.runtime.sendMessage(synthesizeRequest(text), (response: unknown) => {
    if (chrome.runtime.lastError) {
      console.error('Read2Me:', chrome.runtime.lastError.message)
      return
    }
    if (!isSynthesizeResult(response)) return

    void (async () => {
      const audioContext = new AudioContext()
      if (audioContext.state === 'suspended') {
        await audioContext.resume()
      }
      await playAudioBuffer(response.audio, audioContext)
    })()
  })
})
