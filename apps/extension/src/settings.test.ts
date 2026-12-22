import { afterEach, expect, it, vi } from 'vitest'
import { loadSettings, saveSettings } from './settings.ts'

afterEach(() => vi.unstubAllGlobals())

it.each([undefined, 'invalid', 'browser', 'server'])('loads engine preference %s', async engineMode => {
  const local = { get: async () => ({ voice: 'af_bella', speed: 1.3, engineMode }) }
  vi.stubGlobal('chrome', { storage: { local } })
  expect(await loadSettings()).toEqual({
    voice: 'af_bella', speed: 1.3, engineMode: engineMode === 'server' ? 'server' : 'browser',
  })
})

it('persists only settings and retains the engine without storage', async () => {
  const local = { set: vi.fn() }
  vi.stubGlobal('chrome', { storage: { local } })
  const settings = { voice: 'am_michael', speed: 2.2, engineMode: 'server' } as const
  await saveSettings({ ...settings, ...{ status: 'playing' } })
  expect(local.set).toHaveBeenCalledWith(settings)
  vi.stubGlobal('chrome', undefined)
  await saveSettings({ voice: 'af_heart', speed: 0.3, engineMode: 'browser' })
  expect(await loadSettings()).toEqual({ voice: 'af_heart', speed: 0.5, engineMode: 'browser' })
})
