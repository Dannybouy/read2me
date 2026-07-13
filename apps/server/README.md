# Read2Me server

Local TTS Engine (Kokoro-82M) behind a small FastAPI HTTP API. The extension talks
only to this contract (ADR-0001) — never to Kokoro directly.

## Endpoints

### `GET /health`

Liveness check. Returns `200` with `{"ok": true}`.

### `POST /tts`

Synthesize text to a playable WAV.

**Request** — JSON body:

| Field | Type | Required | Notes |
|-------|------|----------|--------|
| `text` | string | yes | Non-empty, not whitespace-only; max 5,000 characters |
| `voice` | string | no | Defaults to `af_heart`; must be in the allow-list below |

**Response** — `200` with raw WAV bytes, `Content-Type: audio/wav` (16-bit PCM, mono, 24 kHz).

**Errors** (FastAPI `{ "detail": ... }` bodies):

| Status | When |
|--------|------|
| `422` | Invalid body (empty/whitespace/overlong `text`, unknown `voice`) |
| `503` | Engine not ready |
| `500` | Unexpected synthesis failure |

**Allowed voices:** `af_heart`, `af_bella`, `af_nicole`, `af_aoede`, `am_michael`, `am_fenrir`, `am_puck`.

**Default voice:** `af_heart`

Interactive schema: with the server running, open [http://127.0.0.1:8000/docs](http://127.0.0.1:8000/docs).

## `/tts` proof (against a running server)

Start the server (`make dev-server` from the repo root), then:

```bash
# from repo root
make tts-proof

# or from apps/server
uv run python scripts/tts_proof.py
```

Writes `samples/tts_proof.wav` (gitignored) and prints the path. Options: `--text`, `--voice`, `--base-url`, `-o`.

## Voice proof (M0)

Synthesize the same English sample for several American English voices (loads Kokoro in-process; does not need the HTTP server):

```bash
# from repo root
make voice-proof

# or from apps/server
uv run python scripts/voice_proof.py
```

Verify existing sample files without re-synthesizing:

```bash
make voice-proof-smoke
```

WAVs land in `samples/` (gitignored).

## Tests

```bash
# fast suite (fake Engine — default)
cd apps/server && uv run pytest

# opt-in real Kokoro end-to-end
cd apps/server && uv run pytest -m slow
```
