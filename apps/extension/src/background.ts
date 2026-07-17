import {
  isSynthesizeRequest,
  selectionReadingCommand,
  synthesizeError,
  synthesizeResult,
} from './messages.ts'
import {
  ServerUnreachableError,
  SynthesisFailedError,
  synthesizeSelection,
} from './tts.ts'

export const SPEAK_SELECTION_COMMAND = 'speak-selection'

chrome.commands.onCommand.addListener((command) => {
  if (command !== SPEAK_SELECTION_COMMAND) return

  void chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
    if (tab?.id == null) return
    void chrome.tabs.sendMessage(tab.id, selectionReadingCommand())
  })
})

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!isSynthesizeRequest(message)) return

  void synthesizeSelection(message.text)
    .then((audio) => {
      sendResponse(synthesizeResult(audio))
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
