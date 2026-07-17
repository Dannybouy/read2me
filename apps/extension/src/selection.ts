/** Return the selection for speech, or null when empty / whitespace-only. */
export function selectionForSpeech(raw: string): string | null {
  if (!raw.trim()) return null
  return raw
}
