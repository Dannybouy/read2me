# Read2Me

A personal, local-first read-aloud tool: a Chrome extension that reads web pages in a
voice I actually like, powered by a TTS model running entirely on my own laptop.
Single user, open source components only, no cloud.

- `apps/extension/` — Chrome extension (MV3, TypeScript): Selection Reading today;
  Continuous Reading, highlights, and Mini-player later.
- `apps/server/` — local TTS server (Python, FastAPI): `POST /tts` returns audio;
  `GET /health`. Launch Engine: Kokoro-82M.
- `CONTEXT.md` — glossary of canonical terms.
- `docs/adr/` — architecture decision records.

## Quick start — Selection Reading (M1)

End-to-end path: select text → **Ctrl+Cmd+M** → background worker `POST`s `/tts` →
content script plays WAV (see [ADR-0002](docs/adr/0002-background-fetch-content-script-playback.md)).

```bash
make setup                 # once
make build-extension       # apps/extension/dist
make dev-server            # http://127.0.0.1:8000
```

1. Chrome → `chrome://extensions` → Developer mode → **Load unpacked** →
   `apps/extension/dist`
2. Open an `http(s)` page, select text, press **Ctrl+Cmd+M** (macOS).
3. You should hear the selection (`af_heart` unless the server is given another voice).

Full load steps, failure checks, and a printable checklist:
[apps/extension/README.md](apps/extension/README.md) (`make selection-proof`).

## Roadmap

- **M0 — Voice proof**: script-only Kokoro synthesis; audition English voices, pick one.
- **M1 — Tracer bullet**: FastAPI `/tts` + minimal extension; select text → hotkey →
  background worker fetches audio → content script plays it (Selection Reading, end to end).
- **M2 — Continuous Reading**: web-page Block Source (Readability-scoped container +
  Block heuristics); click a Block to read from there; prefetch, Block-level highlight,
  auto-advance, auto-scroll.
- **M3 — Mini-player**: play/pause, −10s/+10s (time-based, cross-Block), voice, speed
  (server-side synthesis parameter, mid-read refetch), close, global hotkey,
  server-down state.
- **M4 — Daily-driver hardening**: LaunchAgent install, audio cache keyed
  `(text, voice, speed)`, junk-text hygiene, stateless service worker (survives MV3
  ~30s idle kills; playback state lives in the content script).

**Post-MVP backlog** (in order): Two-tier Highlight (sentence wash + word chip via CSS
Custom Highlight API) → offscreen-document playback (audio survives navigation) →
PDFs via a bundled PDF.js viewer as a second Block Source.

## Reference

The original Speechify interview exercise (hover player, paragraph parser) lives at
`~/Downloads/speechify-clone` — reference only, nothing inherited.
