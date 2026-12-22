# Read2Me extension

Chrome MV3 extension for Continuous Reading and Selection Reading. Open the
Mini-player’s voice panel to choose an engine. Chrome saves the choice locally.

- **Browser (Built-in)** is the default. On first use it downloads the timestamped
  Kokoro-82M model and selected voice from Hugging Face into Cache Storage.
  WebGPU uses fp32 (~326 MB) with a silent warmup. Without an adapter, WASM
  uses q8 (~92 MB). The extension bundles the executable runtime.
- **Local Server** uses the Python server at `http://127.0.0.1:8000`.
  Run `make dev-server` from the repo root for this mode.

## Architecture

The background service worker routes requests to the selected engine. In browser
mode it creates an offscreen document on demand. The document queues requests
for a dedicated worker and unloads the worker after five idle minutes. Both
engines return WAV audio and word timings to the content script for playback and
highlighting. See ADR-0002 for the original server architecture.

## Hotkey

| Platform | Chord |
|----------|--------|
| macOS | **Ctrl+Cmd+M** (`Ctrl+Command+M`) |
| Other | **Ctrl+Shift+M** (Chrome `default` suggested key) |

Command id: `speak-selection`. Remap under `chrome://extensions/shortcuts` if needed.

## Build & load unpacked

From the repo root (Node 24+ via `apps/extension/.nvmrc`):

```bash
make setup-extension          # once: pnpm install
make build-extension          # writes apps/extension/dist
```

Or from this directory:

```bash
pnpm install
pnpm run build
```

Then in Chrome:

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. **Load unpacked** → choose `apps/extension/dist` (the folder that contains `manifest.json`)
4. Confirm “Read2Me” appears with no errors

Reload the extension (circular arrow on the card) after each rebuild.

## Manual Chrome checks

1. Leave `make dev-server` stopped. Reload an article tab after loading the build.
2. Open the voice panel, confirm **Browser (Built-in)** and preview a voice.
   Check download progress, then listen for clear speech.
3. Press Play. Check word highlights, automatic advancement across paragraphs,
   pause, resume, speed changes and seeking.
4. Select some text and press the selection hotkey. Check that only the selection
   plays. An empty selection should show “Nothing selected”.
5. Reload the extension and article. With networking disabled, repeat playback
   using the same cached voice. Browser mode should make no localhost requests.
6. Stop playback and select **Local Server**. Check the offline panel and switch
   back to **Browser (Built-in)**. To verify server playback, start
   `make dev-server`, select **Local Server** again and repeat step 3.

## Develop / test

```bash
pnpm test           # unit tests
pnpm run build      # typecheck + production build into dist/
pnpm run dev        # CRXJS/Vite HMR (advanced); load the path Vite prints if using live reload
```
