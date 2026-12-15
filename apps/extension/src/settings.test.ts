import { afterEach, expect, it, vi } from 'vitest'
import { loadSettings, saveSettings } from './settings.ts'

afterEach(() => vi.unstubAllGlobals())

it('loads and saves only voice and speed and falls back to memory without storage', async () => {
  const local = { get: vi.fn().mockResolvedValue({ voice: 'af_bella', speed: 1.3 }), set: vi.fn() }
  vi.stubGlobal('chrome', { storage: { local } })
  expect(await loadSettings()).toEqual({ voice: 'af_bella', speed: 1.3 })
  const settings = { voice: 'am_michael', speed: 2.2, status: 'playing' }
  await saveSettings(settings)
  expect(local.set).toHaveBeenCalledWith({ voice: 'am_michael', speed: 2.2 })
  vi.stubGlobal('chrome', undefined)
  await saveSettings({ voice: 'af_heart', speed: 0.3 })
  expect(await loadSettings()).toEqual({ voice: 'af_heart', speed: 0.5 })
})
