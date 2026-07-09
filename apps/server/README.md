# Read2Me server

Local TTS Engine (Kokoro-82M) behind a small synthesize interface. FastAPI exposes `GET /health` today; `POST /tts` comes in M1.

## Voice proof (M0)

Synthesize the same English sample for several American English voices:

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

- **Default voice:** `af_heart`
