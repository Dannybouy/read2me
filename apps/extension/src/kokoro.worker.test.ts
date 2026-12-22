import { afterEach, expect, it, vi } from 'vitest'

const { loadModel, infer, wasm } = vi.hoisted(() => {
  const infer = vi.fn(async () => ({
    waveform: { data: new Float32Array(24000) },
    durations: { data: BigInt64Array.of(1n, 2n, 1n, 4n, 2n) },
  }))
  return { infer, loadModel: vi.fn(async () => infer), wasm: {} }
})

vi.mock('@huggingface/transformers', () => ({
  env: { backends: { onnx: { wasm } } },
  StyleTextToSpeech2Model: { from_pretrained: loadModel },
  AutoTokenizer: { from_pretrained: async () => () => ({ input_ids: { data: BigInt64Array.of(1n) } }) },
  Tensor: class {},
}))
vi.mock('phonemizer', () => ({ phonemize: async (text: string) => [text] }))

const originalHandler = self.onmessage
afterEach(() => {
  self.onmessage = originalHandler
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  vi.resetModules()
})

it.each([
  { adapter: {}, device: 'webgpu', dtype: 'fp32', calls: 2 },
  { adapter: null, device: 'wasm', dtype: 'q8', calls: 1 },
  { adapter: undefined, device: 'wasm', dtype: 'q8', calls: 1 },
])('loads $device / $dtype and only warms up WebGPU', async ({ adapter, device, dtype, calls }) => {
  const post = vi.fn()
  const gpu = adapter === undefined ? undefined : { requestAdapter: async () => adapter }
  vi.stubGlobal('navigator', { gpu })
  vi.stubGlobal('postMessage', post)
  vi.stubGlobal('fetch', async () => new Response(new ArrayBuffer(1024 * 512)))
  await import('./kokoro.worker.ts')
  const wasmPaths = 'chrome-extension://test/ort/'
  const message = new MessageEvent('message', { data: { request: { text: 'Hello world' }, wasmPaths } })
  await self.onmessage!(message)
  expect(loadModel).toHaveBeenCalledWith('onnx-community/Kokoro-82M-v1.0-ONNX-timestamped',
    expect.objectContaining({ device, dtype }))
  expect(wasm).toMatchObject({ wasmPaths })
  expect(infer).toHaveBeenCalledTimes(calls)
  const results = post.mock.calls.map(([msg]) => msg).filter(msg => msg.type === 'synthesize-result')
  expect(results).toHaveLength(1)
  expect(results[0].timings).toEqual([
    { word: 'Hello', charStart: 0, charEnd: 5, start: 0.1, end: 0.3 },
    { word: 'world', charStart: 6, charEnd: 11, start: 0.4, end: 0.8 },
  ])
  await self.onmessage!(message)
  expect(loadModel).toHaveBeenCalledOnce()
  expect(infer).toHaveBeenCalledTimes(calls + 1)
})
