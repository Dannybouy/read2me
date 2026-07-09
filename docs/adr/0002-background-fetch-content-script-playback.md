# 0002 — Background worker fetches audio; content script plays it; one request per Block

Date: 2026-07-06
Status: accepted

## Context

The extension must get synthesized audio from the local TTS server and play it in sync
with visual highlighting on the page. Three placements were considered:

- **Content script fetches + plays**: simplest, but since Chrome 85 content-script
  fetches obey the page's CSP/CORS — strict sites (GitHub, many news/docs sites)
  silently block localhost fetches. Unacceptable for a daily-driver.
- **Background service worker fetches, content script plays** (chosen).
- **Offscreen document owns playback**: Chrome's blessed MV3 audio pattern; audio
  survives tab navigation, but playback and highlighting live in different contexts,
  so every highlight tick crosses a message boundary.

Granularity: streaming one long audio file vs one synthesis request per Block. Kokoro
on an M1 synthesizes a paragraph faster than realtime, so streaming buys nothing.

## Decision

1. The **background service worker** performs all HTTP calls to the local server
   (extension `host_permissions` make it immune to page CSP) and ships raw audio
   bytes to the content script.
2. The **content script** decodes and plays audio via Web Audio (`decodeAudioData`
   on an ArrayBuffer — no URL, so no CSP check) and paints highlights in the same
   context, keeping highlight sync local.
3. Synthesis is **one request per Block**, with the next Block prefetched while the
   current one plays. This gives instant skip, per-Block highlight boundaries, and
   pause/resume for free, with no streaming protocol.

## Consequences

- Audio keeps playing when the user switches tabs, but stops if the reading tab is
  navigated away or closed. Surviving navigation requires moving playback to an
  offscreen document later; to keep that refactor contained, the player is a
  self-contained module behind a play/pause/seek/on-progress interface, and all
  control messages route through the background worker.
- The local server needs no CORS or streaming support — plain request/response.
