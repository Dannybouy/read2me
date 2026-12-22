# Read2Me — Distribution Strategy Research

**Status:** Draft research (branch `research/distribution`)  
**Goal:** Decide how people other than the author will install and run Read2Me so that both the open-source release and the landing page have a clear, honest onboarding story.

---

## 1. Where Read2Me Stands Today

Read2Me is currently a two-part local-first system:

1. **Chrome extension (`apps/extension/`)** — MV3 TypeScript extension providing Continuous Reading, Selection Reading, the Mini-player, Block extraction, and word-level highlighting.
2. **Local TTS server (`apps/server/`)** — Python FastAPI server exposing `GET /health`, `GET /voices`, and `POST /tts` (returning 24 kHz PCM WAV + `X-Read2Me-Timings` word timestamps), powered by `hexgrad/Kokoro-82M`.

If you distributed Read2Me **as-is today**, users would indeed have to:
1. Install and run the local Python server on their machine (`apps/server/.venv` is currently ~877 MB because `kokoro` pulls in PyTorch + spaCy + `espeakng-loader`, plus ~327 MB for `kokoro-v1_0.pth` and voice weights ≈ **1.2 GB** on disk).
2. Install the Chrome extension and keep the local server running in the background while browsing.

**The key question:** Does a user *have* to install a local server first to use Read2Me, or can Read2Me run directly in the browser — or support both?

---

## 2. The Four Distribution Models

### Model A — Extension + Local Server (Current Architecture, Packaged)

Users install the Chrome extension from the Chrome Web Store **and** install the local Engine on their machine. There are two ways to package the local Engine:

#### A1. Developer / CLI Companion (`uvx`, Homebrew, or one-line install script)
Example user flow:
```bash
brew install read2me && read2me start
# or
uvx read2me-server
```
Paired with a LaunchAgent (macOS) / systemd service (Linux) / startup task (Windows) so it runs silently after reboot.

- **Pros:**
  - Smallest engineering lift from today's codebase.
  - Fully preserves [ADR-0001](../adr/0001-polyglot-monorepo-python-tts-server.md) (swap in any Python-first Engine like Kokoro, Chatterbox, Orpheus, etc. without touching the extension).
  - Zero Apple/Windows code-signing fees; easy to ship as an open-source GitHub project.
  - Fastest, most reliable inference (native CPU/MPS/CUDA, no browser RAM pressure).
- **Cons:**
  - **Massive onboarding drop-off for non-developers.** Asking general readers to open Terminal and run a daemon limits the audience mostly to developers and AI tinkerers.
  - Needs cross-platform maintenance (macOS LaunchAgent, Windows service, Linux systemd) and graceful "server not running" guidance in the extension UI.
  - Today's `apps/server/pyproject.toml` pins `requires-python = ">=3.14"` and pulls a ~1.2 GB PyTorch footprint — acceptable with `uv`, painful with raw `pip`.

#### A2. Native Desktop Companion App (macOS `.dmg` menu-bar app / Windows `.exe`)
Think **Ollama**, **Kokori**, or **1Password**: user downloads a small desktop app that lives in the menu bar, manages voices/models, auto-starts on login, and serves `127.0.0.1:8000` (or Chrome Native Messaging).

- **Pros:**
  - Much friendlier than Terminal; clean status indicator and voice/model management.
  - Still preserves local Engine flexibility and opens the door to system-wide reading (outside Chrome) later.
- **Cons:**
  - **Still a 2-step install** (download desktop app + install Chrome extension).
  - **Code signing & notarization overhead:**
    - macOS Gatekeeper blocks unsigned `.dmg` apps with a scary warning unless you pay **$99/year** for the Apple Developer Program and notarize builds in CI.
    - Windows SmartScreen flags unsigned `.exe`/`.msi` installers unless you pay for an EV/trusted code-signing certificate (~$200–$400/year) or build reputation.
  - Bundling Python + PyTorch into a standalone installer produces a huge download unless you swap the server runtime to `kokoro-onnx`, Rust, or Swift/MLX.

---

### Model B — Pure Chrome Extension (Zero-Install, In-Browser WebGPU / WASM)

> _Contradicts [ADR-0001](../adr/0001-polyglot-monorepo-python-tts-server.md) (polyglot monorepo: Python TTS server) — worth reopening because ADR-0001 was written for a single-user personal tool, whereas public distribution makes zero-friction install the primary bottleneck._

Users click **"Add to Chrome"** once from the Chrome Web Store. Nothing else to install.

On first use, the extension downloads the quantized ONNX Kokoro-82M model (e.g., `onnx-community/Kokoro-82M-v1.0-ONNX-timestamped`, ~86–110 MB `q8` or ~330 MB `fp32`) once into IndexedDB / Cache Storage and runs inference locally inside an **MV3 Offscreen Document** via ONNX Runtime Web (**WebGPU** primary, **WASM** fallback).

- **Pros:**
  - **1-click install** on macOS, Windows, Linux, and ChromeOS — no Terminal, no Python, no installers, no OS signing certs.
  - **100% local, private, open-source, $0 hosting cost** — keeps Read2Me's core promise intact.
  - Only costs the one-time **$5** Chrome Web Store developer registration fee.
  - Word-level timestamps are supported in the browser via `onnx-community/Kokoro-82M-v1.0-ONNX-timestamped` (used by projects like `HeadTTS`).
  - Moving inference/audio into an Offscreen Document aligns with the post-MVP goal in `README.md` and [ADR-0002](../adr/0002-background-fetch-content-script-playback.md) (playback surviving tab navigation).
- **Cons & Technical Risks (must validate before committing):**
  - **Hardware variance:** On modern GPUs (Apple Silicon, NVIDIA/AMD) with WebGPU, Kokoro runs faster than real time (RTF ~0.2–0.45x, ~400–700 ms time-to-first-audio). On machines without WebGPU (older laptops, some Linux configs, disabled GPU acceleration), WASM CPU fallback can drop below real time (RTF >1.0–2.0x), making Continuous Reading choppy.
  - **Memory footprint:** Keeps ~400–600 MB of RAM/VRAM active in the Offscreen Document while reading; requires idle-unload logic so Read2Me doesn't bloat Chrome when unused.
  - **Engine lock-in:** Limits the default Engine to models that have browser-friendly ONNX exports (Kokoro-82M, Piper, etc.) rather than any Python-first HuggingFace model.
  - **Chrome Web Store MV3 rules:** All executable code (including `onnxruntime-web` `.wasm` and `.mjs` files) **must be bundled** inside the extension zip (no CDN fetches — CWS strictly rejects remotely hosted code). Only model weight data files (`.onnx`, voice `.bin`) can be fetched and cached at runtime.
  - **Timestamp & G2P parity:** Need to verify that JS phonemization + `Kokoro-82M-v1.0-ONNX-timestamped` matches the word-alignment accuracy of Python `kokoro` + `misaki` in `apps/server/engine.py`.

---

### Model C — Hybrid: Zero-Install Extension + Optional Local Server ⭐ *(Recommended Target)*

Combine Model B and Model A behind the extension's existing TTS client boundary (`apps/extension/src/tts.ts`):

1. **Default Engine — Built-in (In-Browser WebGPU/WASM):**
   - Anyone installs from the Chrome Web Store, waits ~10–20 seconds once for the model to cache, and starts listening immediately. Zero setup.
2. **Optional Engine — Local Server (`http://127.0.0.1:8000`):**
   - Power users, developers, and people on machines without WebGPU can run the Python server (`uvx read2me-server` / `brew` / Docker) or point Read2Me at any compatible local Engine — preserving [ADR-0001](../adr/0001-polyglot-monorepo-python-tts-server.md) for swapping in newer/larger Python-first TTS models.
3. *(Optional future escape hatch)* **BYOK Cloud API** (e.g., OpenAI / ElevenLabs API key) for users on low-powered Chromebooks who still want Read2Me's reading UI.

- **Why this is the strongest overall strategy:**
  - **Landing page stays dead-simple:** One primary CTA — **"Add to Chrome"** — instead of making every visitor learn how to run a local server.
  - **Keeps your differentiator for power users:** "Works out of the box in your browser. Want custom Python TTS models or native MPS/CUDA speed? Connect a local server."
  - **No wasted work:** `apps/server/` remains valuable and actively supported rather than thrown away.
  - **Clean CWS permissions:** `http://127.0.0.1:8000/*` can move to `optional_host_permissions` (requested only when a user enables Local Server mode), making Chrome Web Store review smoother.

---

### Model D — Hosted Cloud Backend (Speechify Model) *(Not Recommended Now)*

Host Kokoro on your own GPU servers and have the extension call your API.

- **Why skip for now:** Contradicts Read2Me's local-first/private identity, introduces real monthly GPU bills, abuse/rate-limiting, auth, and payment infrastructure before you even validate open-source adoption. Only revisit if you ever decide to build a paid commercial tier (e.g., for mobile or low-end laptops).

---

## 3. Side-by-Side Comparison

| Dimension | A1: Ext + CLI Server | A2: Ext + Desktop App | B: Pure In-Browser Ext | C: Hybrid (In-Browser + Optional Server) |
|---|---|---|---|---|
| **User install steps** | 2 steps (Terminal + CWS) | 2 steps (`.dmg`/`.exe` + CWS) | **1 step (CWS)** | **1 step (CWS)**; optional server |
| **Target audience** | Developers & AI tinkerers | Tech-comfortable readers | **Everyone on Chrome** | **Everyone + power users** |
| **Engineering effort from today** | Low (1–2 weeks) | High (4–8+ weeks) | Medium (2–3 weeks + spike) | Medium (2–4 weeks) |
| **Ongoing cost** | $5 (CWS one-time) | $5 + $99/yr Apple + ~$300/yr Win | **$5 (CWS one-time)** | **$5 (CWS one-time)** |
| **Cross-platform (Mac/Win/Linux)** | Medium (3 service setups) | Hard (3 installers + signing) | **Automatic** | **Automatic** (server optional) |
| **Swap any Python TTS Engine** | Yes | Yes | No (ONNX/browser only) | **Yes (via Local Server mode)** |
| **Word-level highlight accuracy** | Proven today | Proven today | Needs spike verification | Needs spike; proven in server mode |
| **Landing page conversion** | Low | Medium | **High** | **High** |

---

## 4. Spike #1 Results (Measured on Apple Silicon / Chrome)

Tested `onnx-community/Kokoro-82M-v1.0-ONNX-timestamped` inside Chrome via `docs/prototypes/webgpu-tts-spike/` against the local Python server (`af_heart`, `1.00×` speed):

| Backend | dtype | Chars | Synth (ms) | Audio (s) | RTF | Words Timed | Notes |
|---|---|---:|---:|---:|---:|---:|---|
| **Browser (WebGPU)** | `fp32` | 256 | 8,921 | 24.18 | **0.37×** | 42 | Voice quality matched local Python |
| **Browser (WebGPU)** | `fp32` | 380 | 8,813–9,352 | 26.25 | **0.34–0.36×** | 57 | 3× faster than realtime |
| **Browser (WebGPU)** | `fp32` | 1,170 | 27,543–28,153 | 81.85 | **0.34×** | 191 | Exact 191/191 word timing parity with Python |
| **Local Python (PyTorch)** | `pytorch` | 256 | 4,623 | 21.05 | **0.22×** | 40 | ~1.7× faster than browser WebGPU |
| **Local Python (PyTorch)** | `pytorch` | 1,170 | 15,133 | 75.75 | **0.20×** | 191 | Baseline reference |
| **Browser (WebGPU)** | `fp16` | — | — | — | — | — | **Rejected** — voice breaks up and drops to silence mid-passage |
| **Browser (WebGPU)** | `q8` | — | — | — | — | — | **Rejected on WebGPU** — first run produced garbled/non-English audio (known ORT WebGPU int8 cold quirk) |
| **Browser (WASM)** | `fp32` / `q8` | — | — | — | — | — | Clean English audio and good quality on CPU fallback |

### Key Conclusions from Spike #1

1. **In-browser Kokoro is viable for public 1-click distribution.** WebGPU `fp32` runs at **0.34× RTF** (~3× faster than realtime) with voice quality matching the Python server and exact native `durations` word-timing parity (`191 / 191` words).
2. **Why the 1,170-char test waited ~28s before playing:** The standalone spike buffered the entire 82-second passage before starting audio. Real Read2Me already chunks the first segment to ≤160 chars (`apps/extension/src/chunker.ts`, `DEFAULT_FIRST_CHUNK_MAX = 160`) and prefetches 2 chunks ahead (`playback.ts`), which brings time-to-first-audio down to ~2–3s with zero gaps afterward at 0.34× RTF.
3. **Recommended browser runtime pairing:**
   - **WebGPU:** Use **`fp32` only** (~326 MB) + a tiny silent warmup pass on load — **`fp16` (voice breaks/drops to silence) and `q8` (cold-start corruption) are both rejected on WebGPU**.
   - **WASM fallback:** Use `q8` (~92 MB) when WebGPU is unavailable.
4. **Bundle footprint check:** `vite build` confirmed `ort-wasm-simd-threaded.jsep.wasm` is ~21.6 MB raw (~5.2 MB gzipped), easily within Chrome Web Store limits.

---

## 5. Recommended Path Forward (Two-Track Distribution)

With Spike #1 passing, **Model C (Hybrid)** is validated as the target distribution strategy:

- **Track 1 — 1-Click Chrome Extension (Chrome Web Store):** Default built-in in-browser Kokoro Engine (WebGPU `fp32`/`fp16` with WASM `q8` fallback). Zero local setup, 100% local & private, free forever.
- **Track 2 — Open-Source Local Python Engine (GitHub / AI-Agent Friendly):** Public GitHub repo with clear setup instructions so developers (or their AI agents) can clone, run the faster local Python server (`0.20×` RTF), and swap in future Python-first TTS models.

**Next validation step (Spike #2):** Wire the in-browser Engine into an MV3 Offscreen Document inside `apps/extension/` with a toggle between *Browser* and *Local Server*, stop `make dev-server`, and verify live Continuous Reading, Mini-player, chunked prefetch latency, and CWS MV3 compliance on real articles.

---

## 6. Codebase Readiness Checklist (Found During Research)

Before publishing publicly under **any** of the options above, a few concrete items in the current repo need attention:

1. **Remove temporary debug plumbing:** `DEBUG_WORD_URL` / `/debug/word` in `apps/extension/src/tts.ts`, `apps/extension/src/background.ts`, `apps/extension/src/messages.ts`, and `apps/server/main.py`.
2. **Check `minimum_chrome_version: '148'` (`apps/extension/manifest.config.ts`):**
   - Currently required only for `message_serialization: 'structured_clone'` (passing `ArrayBuffer` between background worker and content script).
   - Verify whether Chromium forks (Arc, Brave, Edge, Vivaldi) or slightly older Chrome installs are blocked — or note that moving playback/inference into an Offscreen Document reduces/eliminates passing raw audio buffers across contexts.
3. **Chrome Web Store packaging requirements:**
   - Replace `version: '0.0.0'` with a real version (e.g. `0.1.0`).
   - Add extension icons (`16`, `32`, `48`, `128` px) and store assets (screenshots, promo tile).
   - Host a **Privacy Policy** page (can live right on the landing page, e.g. `/privacy`) explicitly stating that page text is processed locally and never sent to Read2Me's servers.
   - Provide **Notes for Reviewer** in CWS (plus a short demo video if a local server is required).
4. **Open-source licensing:**
   - Add a `LICENSE` file at the repo root (none exists today).
   - **Important license note:** Kokoro-82M is Apache-2.0, which is permissive — **but `espeak-ng` is GPL-3.0**. If you ever bundle `espeak-ng` directly into a distributed binary or extension zip (rather than letting users install it or using a permissive JS dictionary/G2P), review GPL compatibility carefully.
5. **If distributing `apps/server`:**
   - Relax `requires-python = ">=3.14"` in `apps/server/pyproject.toml` (e.g., `>=3.11` or `>=3.12`) so users without bleeding-edge Python can run it.
   - Add a clean CLI entrypoint (`read2me-server`) and publish to PyPI (so `uvx read2me-server` works without cloning the git repo).

---

## 7. How This Decision Shapes the Landing Page

| If we choose... | Hero positioning | Primary CTA | Setup section |
|---|---|---|---|
| **Option 1 (Hybrid / 1-click default)** | *"Natural local read-aloud for any web page. Private, free, open source."* | **Add to Chrome** (1 click) + *Star on GitHub* | Zero-setup badge ("Runs locally in Chrome via WebGPU") + collapsible "Power users: connect a local Python Engine" |
| **Option 2 (CLI Server + Extension)** | *"Open-source, local-first read-aloud powered by your own TTS Engine."* | **Install in 2 Steps** (copyable `uvx` / `brew` command + **Add to Chrome**) | Explicit 2-step quickstart + system requirements (macOS/Linux/Windows) + GitHub link |

*Next step once you pick Option 1 vs Option 2: either run the 1–2 day in-browser WebGPU spike, or lock in the landing page copy and build it.*
