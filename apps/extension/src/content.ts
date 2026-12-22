import { extractBlocks, isReadableArticle, type Block } from './extractor.ts'
import { PageHighlighter } from './highlight.ts'
import { HoverPlay } from './hoverplay.ts'
import {
  debugWordMessage,
  fetchVoicesRequest,
  isEngineProgress,
  isFetchVoicesError,
  isFetchVoicesResult,
  isSelectionReadingCommand,
  isSynthesizeError,
  isSynthesizeResult,
  isTogglePlayerCommand,
  isTogglePlayPauseCommand,
  synthesizeRequest,
} from './messages.ts'
import { MiniPlayer } from './miniplayer.ts'
import { showNotice } from './notice.ts'
import { estimateReadingSeconds, isReading, PlaybackController, VoicePreview } from './playback.ts'
import { selectionForSpeech } from './selection.ts'
import { loadSettings, saveSettings, type EngineMode, type Settings } from './settings.ts'

const INIT_FLAG = '__read2meContentInitialized'

async function synthesizeViaBackground(text: string, settings: Settings) {
  const response: unknown = await chrome.runtime.sendMessage(synthesizeRequest(text, settings))
  if (isSynthesizeError(response)) throw Object.assign(new Error(response.message), { kind: response.kind })
  if (!isSynthesizeResult(response)) throw new Error('Could not synthesize speech')
  return { audio: response.audio, timings: response.timings ?? [] }
}

async function loadVoices(engineMode: EngineMode) {
  const response: unknown = await chrome.runtime.sendMessage(fetchVoicesRequest(engineMode))
  if (isFetchVoicesError(response)) throw response
  if (!isFetchVoicesResult(response)) throw new Error('Invalid voice catalog')
  return response.voices
}

// TEMPORARY DEBUG TRANSCRIPT (safe to delete later)
function logDebugWord(word: string, options?: { newBlock?: boolean; done?: boolean }): void {
  try {
    void chrome.runtime.sendMessage(debugWordMessage(word, options)).catch(() => {})
  } catch {
    // The extension can reload before a tab has stopped playing.
  }
}

function initRead2Me(): void {
  const globalRecord = globalThis as Record<string, unknown>
  if (globalRecord[INIT_FLAG]) return
  globalRecord[INIT_FLAG] = true

  let blocks: Block[] = []
  let estimate = 0
  let dismissed = false
  const highlighter = new PageHighlighter()
  const preview = new VoicePreview(synthesizeViaBackground)
  const controller = new PlaybackController({
    synthesize: synthesizeViaBackground,
    onWordChange: (word, newBlock) => {
      if (controller.getSnapshot().engineMode === 'server') logDebugWord(word.word, { newBlock })
    },
    onSessionFinish: () => {
      if (controller.getSnapshot().engineMode === 'server') logDebugWord('', { done: true })
    },
  })

  function refreshBlocks(): void {
    blocks = extractBlocks(document)
    estimate = estimateReadingSeconds(blocks)
    hover.setBlocks(blocks)
  }

  function show(): void {
    dismissed = false
    const snapshot = controller.getSnapshot()
    player.show(snapshot, estimate / snapshot.speed, blocks[0]?.element)
    hover.setEnabled(true)
  }

  function close(): void {
    dismissed = true
    hover.setEnabled(false)
    player.hide()
    controller.stop()
    highlighter.clear()
  }

  function readPage(index: number): void {
    player.closePanel()
    if (!blocks.length) {
      showNotice('No readable blocks found on this page')
      return
    }
    highlighter.resetAutoScroll()
    void controller.start(blocks, index)
  }

  function toggle(): void {
    const status = controller.getSnapshot().status
    if (isReading(status)) {
      if (status === 'paused') highlighter.resetAutoScroll()
      void controller.togglePlayPause()
      return
    }
    refreshBlocks()
    show()
    readPage(0)
  }

  const hover = new HoverPlay(readPage, toggle)
  const player = new MiniPlayer({
    toggle,
    close,
    stop: () => controller.stop(),
    seek: seconds => {
      highlighter.resetAutoScroll()
      void controller.seekBy(seconds)
    },
    setSpeed: speed => {
      controller.setSpeed(speed)
      void saveSettings(controller.getSnapshot())
    },
    setVoice: voice => {
      controller.setVoice(voice)
      void saveSettings(controller.getSnapshot())
    },
    setEngineMode: mode => {
      controller.setEngineMode(mode)
      void saveSettings(controller.getSnapshot())
    },
    loadVoices: () => loadVoices(controller.getSnapshot().engineMode),
    preview: (voice, ended) => preview.play(voice, ended, controller.getSnapshot().engineMode),
    stopPreview: () => preview.stop(),
    notice: showNotice,
  })

  let hadError = false
  controller.subscribe(snapshot => {
    const block = snapshot.mode === 'page' && isReading(snapshot.status)
      ? blocks[snapshot.itemIndex] : null
    highlighter.setActive(block ?? null, snapshot.activeWord)
    hover.render(snapshot)
    player.render(snapshot, estimate / snapshot.speed)
    if (snapshot.status === 'error' && !hadError) {
      if (snapshot.errorKind === 'server-unreachable') player.offline(() => void controller.retry())
      else showNotice(snapshot.errorMessage ?? 'Playback failed')
    }
    hadError = snapshot.status === 'error'
  })

  function autoDock(): void {
    if (dismissed || controller.getSnapshot().status !== 'idle') return
    refreshBlocks()
    if (player.isVisible() || isReadableArticle(blocks)) show()
  }

  let followUp: number
  function checkPage(): void {
    autoDock()
    window.clearTimeout(followUp)
    followUp = window.setTimeout(autoDock, 500)
  }

  const ready = loadSettings().then(({ voice, speed, engineMode }) => {
    controller.setEngineMode(engineMode)
    controller.setVoice(voice)
    controller.setSpeed(speed)
    checkPage()
    let url = location.href
    const watcher = window.setInterval(() => {
      if (!chrome.runtime?.id) {
        window.clearInterval(watcher)
        close()
        return
      }
      if (url === location.href) return
      url = location.href
      close()
      dismissed = false
      checkPage()
    }, 750)
  })

  chrome.runtime.onMessage.addListener(message => {
    if (isEngineProgress(message)) {
      player.progress(message.status)
    } else if (isSelectionReadingCommand(message)) {
      const text = selectionForSpeech(window.getSelection()?.toString() ?? '')
      if (!text) return showNotice('Nothing selected')
      void ready.then(() => {
        if (!player.isVisible()) refreshBlocks()
        show()
        player.closePanel()
        void controller.start([{ id: 'selection', text }], 0, 'selection')
      })
    } else if (isTogglePlayerCommand(message)) {
      void ready.then(() => {
        if (player.isVisible()) return close()
        refreshBlocks()
        show()
      })
    } else if (isTogglePlayPauseCommand(message)) {
      void ready.then(toggle)
    }
  })
}

initRead2Me()
