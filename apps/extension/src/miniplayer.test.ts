import { afterEach, expect, it, vi } from 'vitest'
import { MiniPlayer } from './miniplayer.ts'
import { PlaybackController } from './playback.ts'
import { DEFAULT_VOICES } from './settings.ts'

let player: MiniPlayer

function mount() {
  const idle = new PlaybackController({ synthesize: vi.fn() }).getSnapshot()
  const actions = {
    toggle: vi.fn(), close: vi.fn(() => player.hide()), stop: vi.fn(() => player.render(idle, 240)),
    setSpeed: vi.fn(), setEngineMode: vi.fn(), setVoice: vi.fn(), seek: vi.fn(), notice: vi.fn(),
    preview: vi.fn(async () => {}), stopPreview: vi.fn(),
    loadVoices: vi.fn(async () => DEFAULT_VOICES),
  }
  player = new MiniPlayer(actions)
  player.show(idle, 240)
  const host = document.querySelector('[data-read2me-ui="miniplayer"]')!
  const root = host.shadowRoot!
  const button = (selector: string) => root.querySelector<HTMLButtonElement>(selector)!
  return { idle, actions, root, button, host }
}

afterEach(() => {
  player.hide()
  document.body.removeAttribute('style')
  vi.restoreAllMocks()
})

it('shows adaptive idle, loading and active states and preserves text selection', () => {
  document.body.style.backgroundColor = 'rgb(12, 12, 12)'
  const { actions, root, idle, host, button } = mount()
  expect(host.classList.contains('dark')).toBe(false)
  expect(root.querySelector('.stage')!.classList.contains('dark')).toBe(true)
  expect(button('.listen').textContent).toContain('~4m')
  const down = new MouseEvent('mousedown', { cancelable: true, bubbles: true })
  button('.primary').dispatchEvent(down)
  expect(down.defaultPrevented).toBe(true)
  button('.primary').click()
  expect(actions.toggle).toHaveBeenCalledOnce()
  player.render({ ...idle, status: 'loading' }, 240)
  expect(root.querySelector('.spinner')).toBeTruthy()
  player.render({ ...idle, status: 'playing', remainingSeconds: 222 }, 240)
  expect(button('.primary').title).toContain('Pause')
  expect(root.querySelector('.time')!.textContent).toBe('3:42')
  button('.back').click()
  button('.forward').click()
  expect(actions.seek.mock.calls).toEqual([[-10], [10]])
})

it('steps speed and updates the duration while open, closing on Escape and outside press', () => {
  const { idle, actions, root, button } = mount()
  button('.speed').click()
  button('[data-rate="1.5"]').click()
  expect(actions.setSpeed).toHaveBeenCalledWith(1.5)
  player.render({ ...idle, speed: 1.5 }, 160)
  expect(root.querySelector('.panel small')?.textContent).toBe('~3m left')
  button('.steps button:last-child').click()
  expect(actions.setSpeed).toHaveBeenLastCalledWith(1.6)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  expect(button('.panel').hidden).toBe(true)
  button('.speed').click()
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  expect(button('.panel').hidden).toBe(true)
})

it('locks voice when paused, then stops and opens the cached picker with cancellable previews', async () => {
  const { idle, actions, root, button } = mount()
  player.render({ ...idle, status: 'paused' }, 240)
  button('.voice').click()
  expect(root.textContent).toContain('Stop reading to change voice')
  button('.keep').click()
  expect(actions.stop).not.toHaveBeenCalled()
  button('.voice').click()
  button('.choice').click()
  await vi.waitFor(() => expect(root.querySelectorAll('.pick')).toHaveLength(7))
  expect(actions.stop).toHaveBeenCalledOnce()
  button('.preview').click()
  await Promise.resolve()
  expect(root.querySelectorAll('.eq i')).toHaveLength(3)
  button('.preview').click()
  expect(actions.stopPreview).toHaveBeenCalledOnce()
  button('[title="af_bella"]').click()
  expect(actions.setVoice).toHaveBeenCalledWith('af_bella')
  button('.voice').click()
  await Promise.resolve()
  expect(actions.loadVoices).toHaveBeenCalledOnce()
  button('.preview').click()
  button('.close').click()
  expect(actions.stopPreview).toHaveBeenCalledTimes(2)
  expect(player.isVisible()).toBe(false)
})

it('shows offline actions and retries the failed catalog and sample separately', async () => {
  const { root, actions, button } = mount()
  const offline = { kind: 'server-unreachable' }
  actions.loadVoices.mockRejectedValueOnce(offline)
  button('.voice').click()
  await vi.waitFor(() => expect(root.textContent).toContain('Local TTS server offline'))
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  button('.copy').click()
  await Promise.resolve()
  expect(write).toHaveBeenCalledWith('make dev-server')
  expect(button('.copy').textContent).toBe('Copied')
  button('.choice').click()
  await vi.waitFor(() => expect(root.querySelector('.preview')).toBeTruthy())
  expect(actions.loadVoices).toHaveBeenCalledTimes(2)
  actions.preview.mockRejectedValueOnce(offline)
  button('.preview').click()
  await vi.waitFor(() => expect(root.querySelector('.copy')).toBeTruthy())
  button('.choice').click()
  await vi.waitFor(() => expect(actions.preview).toHaveBeenCalledTimes(2))
})

it('changes engines, refreshes the catalog and offers a way back when offline', async () => {
  const { root, actions, button, idle } = mount()
  actions.setEngineMode.mockImplementation(engineMode => player.render({ ...idle, engineMode }, 240))
  button('.voice').click()
  expect(button('[data-engine="browser"]').getAttribute('aria-pressed')).toBe('true')
  actions.loadVoices.mockRejectedValueOnce({ kind: 'server-unreachable' })
  button('[data-engine="server"]').click()
  await vi.waitFor(() => expect(root.querySelector('.fallback')).toBeTruthy())
  expect(actions.setEngineMode).toHaveBeenCalledWith('server')
  button('.fallback').click()
  expect(actions.setEngineMode).toHaveBeenLastCalledWith('browser')
  await vi.waitFor(() => expect(root.querySelectorAll('.pick')).toHaveLength(7))
  expect(actions.loadVoices).toHaveBeenCalledTimes(3)
})

it('displays download status only while waiting for speech', () => {
  const { idle, root } = mount()
  player.render({ ...idle, status: 'loading' }, 240)
  player.progress('Loading Kokoro · 32 MB')
  expect(root.querySelector('.engine-progress')?.textContent).toContain('32 MB')
  player.render({ ...idle, status: 'playing' }, 240)
  expect(root.querySelector('.engine-progress')?.hasAttribute('hidden')).toBe(true)
})
