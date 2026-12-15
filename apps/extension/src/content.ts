import {
  createRangeForBlockSpan,
  extractBlocks,
  findBlockIndexForElement,
  type Block,
} from './extractor.ts'
import { PageHighlighter } from './highlight.ts'
import {
  debugWordMessage,
  isSelectionReadingCommand,
  isSynthesizeError,
  isSynthesizeResult,
  isToggleTestbarCommand,
  synthesizeRequest,
  type WordTiming,
} from './messages.ts'
import { showNotice } from './notice.ts'
import { PlaybackController, type PlaybackSnapshot } from './playback.ts'
import { selectionForSpeech } from './selection.ts'
import { TestBar } from './testbar.ts'

const INIT_FLAG = '__read2meContentInitialized'

function synthesizeViaBackground(
  text: string,
): Promise<{ audio: ArrayBuffer; timings: WordTiming[] }> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(synthesizeRequest(text), (response: unknown) => {
      if (chrome.runtime.lastError) {
        reject(new Error('Could not speak selection'))
        return
      }
      if (isSynthesizeError(response)) {
        reject(new Error(response.message))
        return
      }
      if (!isSynthesizeResult(response)) {
        reject(new Error('Could not speak selection'))
        return
      }
      resolve({ audio: response.audio, timings: response.timings ?? [] })
    })
  })
}

// TEMPORARY DEBUG TRANSCRIPT (safe to delete later)
function logDebugWord(word: string, options?: { newBlock?: boolean; done?: boolean }): void {
  try {
    chrome.runtime.sendMessage(debugWordMessage(word, options))
  } catch {
    // Ignore if background worker is reloading.
  }
}

function isRead2MeTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return target.closest('[data-read2me-ui], [data-read2me-notice]') !== null
}

function initRead2Me(): void {
  const globalRecord = globalThis as Record<string, unknown>
  if (globalRecord[INIT_FLAG]) return
  globalRecord[INIT_FLAG] = true

  let blocks: Block[] = []
  let pickMode = false

  const highlighter = new PageHighlighter(document)
  const controller = new PlaybackController({
    synthesize: synthesizeViaBackground,
    onWordChange: (activeWord, isNewItem) => {
      // TEMPORARY DEBUG TRANSCRIPT (safe to delete later)
      logDebugWord(activeWord.word, { newBlock: isNewItem })

      if (controller.getSnapshot().mode !== 'page') return
      const block = blocks[activeWord.itemIndex]
      if (!block) return
      const range = createRangeForBlockSpan(block, activeWord.charStart, activeWord.charEnd)
      highlighter.setActiveWord(range)
    },
    onSessionFinish: () => {
      highlighter.setActiveWord(null)
      // TEMPORARY DEBUG TRANSCRIPT (safe to delete later)
      logDebugWord('', { done: true })
    },
  })

  const refreshBlocks = (): Block[] => {
    blocks = extractBlocks(document)
    return blocks
  }

  const syncTestBar = (snapshot: PlaybackSnapshot = controller.getSnapshot()): void => {
    if (!testBar.isVisible()) return
    testBar.render({
      playback: snapshot,
      pickMode,
      detectedBlockCount: blocks.length,
    })
  }

  const setPickMode = (next: boolean): void => {
    if (pickMode === next) return
    pickMode = next
    if (pickMode) {
      refreshBlocks()
      if (blocks.length === 0) {
        pickMode = false
        showNotice('No readable blocks found on this page')
      } else {
        document.addEventListener('mouseover', handlePickHover, true)
        document.addEventListener('click', handlePickClick, true)
        document.addEventListener('keydown', handlePickKeydown, true)
      }
    } else {
      document.removeEventListener('mouseover', handlePickHover, true)
      document.removeEventListener('click', handlePickClick, true)
      document.removeEventListener('keydown', handlePickKeydown, true)
      highlighter.setHover(null)
    }
    syncTestBar()
  }

  const handlePickHover = (event: MouseEvent): void => {
    if (!pickMode) return
    if (isRead2MeTarget(event.target)) {
      highlighter.setHover(null)
      return
    }
    const idx = findBlockIndexForElement(blocks, event.target)
    highlighter.setHover(idx >= 0 ? blocks[idx]!.element : null)
  }

  const handlePickClick = (event: MouseEvent): void => {
    if (!pickMode) return
    if (isRead2MeTarget(event.target)) return

    const idx = findBlockIndexForElement(blocks, event.target)
    if (idx < 0) return

    event.preventDefault()
    event.stopPropagation()
    highlighter.setHover(null)
    highlighter.resetAutoScroll()
    void controller.start(blocks, idx, 'page')
  }

  const handlePickKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && pickMode) {
      setPickMode(false)
    }
  }

  const startReadingPage = (): void => {
    const found = refreshBlocks()
    if (found.length === 0) {
      showNotice('No readable blocks found on this page')
      syncTestBar()
      return
    }
    highlighter.resetAutoScroll()
    void controller.start(found, 0, 'page')
  }

  const speakCurrentSelection = (): void => {
    const text = selectionForSpeech(window.getSelection()?.toString() ?? '')
    if (text === null) {
      showNotice('Nothing selected')
      return
    }
    void controller.start([{ id: 'selection', text }], 0, 'selection')
  }

  const testBar = new TestBar({
    onReadPage: () => startReadingPage(),
    onTogglePickMode: () => setPickMode(!pickMode),
    onSpeakSelection: () => speakCurrentSelection(),
    onTogglePlayPause: () => {
      void controller.togglePlayPause()
    },
    onPrevBlock: () => {
      highlighter.resetAutoScroll()
      void controller.prevItem()
    },
    onNextBlock: () => {
      highlighter.resetAutoScroll()
      void controller.nextItem()
    },
    onStop: () => {
      controller.stop()
      highlighter.setActive(null)
    },
    onClose: () => {
      setPickMode(false)
      testBar.hide()
    },
  })

  controller.subscribe((snapshot) => {
    if (
      snapshot.mode === 'page' &&
      (snapshot.status === 'loading' ||
        snapshot.status === 'playing' ||
        snapshot.status === 'paused')
    ) {
      const activeBlock = blocks[snapshot.itemIndex]
      highlighter.setActive(activeBlock?.element ?? null)
      if (!snapshot.activeWord) {
        highlighter.setActiveWord(null)
      }
    } else {
      highlighter.setActive(null)
    }

    if (snapshot.status === 'error' && snapshot.errorMessage && !testBar.isVisible()) {
      showNotice(snapshot.errorMessage)
    }

    syncTestBar(snapshot)
  })

  chrome.runtime.onMessage.addListener((message) => {
    if (isSelectionReadingCommand(message)) {
      speakCurrentSelection()
      return
    }
    if (isToggleTestbarCommand(message)) {
      if (testBar.isVisible()) {
        setPickMode(false)
        testBar.hide()
      } else {
        refreshBlocks()
        testBar.show({
          playback: controller.getSnapshot(),
          pickMode,
          detectedBlockCount: blocks.length,
        })
      }
    }
  })
}

initRead2Me()
