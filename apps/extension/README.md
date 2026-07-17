# Read2Me extension

Chrome MV3 extension for Selection Reading: select text on a page, press the hotkey,
hear speech from the local TTS server.

## Architecture (ADR-0002)

- The **background service worker** owns all HTTP calls to `http://127.0.0.1:8000/tts`.
- The **content script** receives raw WAV bytes and plays them with Web Audio
  (`decodeAudioData`). It does **not** fetch localhost (page CSP cannot block the path).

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

## Selection Reading demo (by ear)

1. Start the local server from the repo root: `make dev-server`  
   (or `make dev` — the Vite/CRXJS side is optional for this proof)
2. Load the unpacked build as above (fresh `make build-extension` if you haven’t).
3. Open any `http://` or `https://` page (not `chrome://`).
4. Select a short non-empty span of English text.
5. Press **Ctrl+Cmd+M** (macOS).
6. **Expected:** you hear that selection spoken (default server voice `af_heart`).

### Failure checks (optional)

| Action | Expected on-page notice |
|--------|-------------------------|
| Hotkey with no / whitespace-only selection | “Nothing selected” (no `/tts` call) |
| Stop the server, select text, hotkey | “TTS server unreachable” |

## Manual proof checklist

Print this list anytime with `make selection-proof` from the repo root.

- [ ] `make setup` (or at least `setup-extension` + `setup-server`) has been run once
- [ ] `make build-extension` completed without errors
- [ ] Unpacked extension loaded from `apps/extension/dist` with no Chrome errors
- [ ] `make dev-server` is running (`GET http://127.0.0.1:8000/health` → `{"ok":true}`)
- [ ] Non-empty selection + **Ctrl+Cmd+M** produces audible speech
- [ ] Empty selection + hotkey shows “Nothing selected”
- [ ] (Optional) Server stopped + selection + hotkey shows “TTS server unreachable”

## Develop / test

```bash
pnpm test           # unit tests
pnpm run build      # typecheck + production build into dist/
pnpm run dev        # CRXJS/Vite HMR (advanced); load the path Vite prints if using live reload
```
