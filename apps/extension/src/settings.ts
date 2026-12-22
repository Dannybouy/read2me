import type { VoiceInfo } from './messages.ts'

export const VOICE_SAMPLE_TEXT = 'Good tools disappear into the flow of reading, letting your eyes and ears move together at your own pace.'

export const DEFAULT_VOICES: VoiceInfo[] = [
  { id: 'af_heart', name: 'Heart', description: 'Warm · US Female' },
  { id: 'af_bella', name: 'Bella', description: 'Bright · US Female' },
  { id: 'af_nicole', name: 'Nicole', description: 'Soft · US Female' },
  { id: 'af_aoede', name: 'Aoede', description: 'Clear · US Female' },
  { id: 'am_michael', name: 'Michael', description: 'Deep · US Male' },
  { id: 'am_fenrir', name: 'Fenrir', description: 'Crisp · US Male' },
  { id: 'am_puck', name: 'Puck', description: 'Lively · US Male' },
]

export type EngineMode = 'browser' | 'server'
export type Settings = { voice: string; speed: number; engineMode: EngineMode }
export const DEFAULT_SETTINGS: Settings = { voice: 'af_heart', speed: 1, engineMode: 'browser' }
let memory = { ...DEFAULT_SETTINGS }

export function normalizeSpeed(speed: number): number {
  return Number.isNaN(speed) ? 1 : Math.round(Math.max(0.5, Math.min(2.5, speed)) * 10) / 10
}

export async function loadSettings(): Promise<Settings> {
  try {
    const stored = await globalThis.chrome?.storage?.local?.get(DEFAULT_SETTINGS)
    if (stored) {
      const { voice, speed, engineMode } = stored
      memory = {
        engineMode: engineMode === 'server' ? 'server' : 'browser',
        voice: typeof voice === 'string' && voice.trim() ? voice : DEFAULT_SETTINGS.voice,
        speed: typeof speed === 'number' ? normalizeSpeed(speed) : 1,
      }
    }
  } catch { /* Keep this tab's settings if storage is unavailable. */ }
  return { ...memory }
}

export async function saveSettings({ voice, speed, engineMode }: Settings): Promise<void> {
  memory = { voice, engineMode, speed: normalizeSpeed(speed) }
  try {
    await globalThis.chrome?.storage?.local?.set(memory)
  } catch { /* In-memory fallback. */ }
}
