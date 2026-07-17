/** Decode raw audio bytes and play them via Web Audio (no URL / no page CSP). */
export async function playAudioBuffer(
  bytes: ArrayBuffer,
  audioContext: AudioContext,
): Promise<void> {
  const decoded = await audioContext.decodeAudioData(bytes)
  const source = audioContext.createBufferSource()
  source.buffer = decoded
  source.connect(audioContext.destination)
  source.start()
}
