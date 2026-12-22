export type DeviceKind = 'webgpu' | 'wasm'
export type DtypeKind = 'fp32' | 'fp16' | 'q8' | 'q4f16'

export type WordTiming = {
  word: string
  start: number
  end: number
  charStart: number
  charEnd: number
}

export type LoadRequest = {
  type: 'load'
  device: DeviceKind
  dtype: DtypeKind
}

export type SynthesizeRequest = {
  type: 'synthesize'
  id: number
  text: string
  voice: string
  speed: number
}

export type WorkerRequest = LoadRequest | SynthesizeRequest

export type ProgressEvent = {
  type: 'progress'
  file: string
  status: string
  progress?: number
  loaded?: number
  total?: number
}

export type LoadedEvent = {
  type: 'loaded'
  device: DeviceKind
  dtype: DtypeKind
  loadMs: number
  downloadedBytes: number
}

export type SynthesizedEvent = {
  type: 'synthesized'
  id: number
  audio: Float32Array
  sampleRate: number
  timings: WordTiming[]
  synthMs: number
  phonemizeMs: number
  durationSec: number
  rtf: number
  hasDurations: boolean
  outputKeys: string[]
  chunkCount: number
}

export type ErrorEvent = {
  type: 'error'
  id?: number
  message: string
}

export type WorkerResponse = ProgressEvent | LoadedEvent | SynthesizedEvent | ErrorEvent
