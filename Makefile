.PHONY: setup setup-extension setup-server dev dev-extension dev-server voice-proof voice-proof-smoke tts-proof

# Make does not load interactive shell rc files, so nvm/node may be missing.
# Prefer nvm's Node 24+ (Vite 8 / Rolldown need ^20.19 || >=22.12).
define NVM_HOOK
export NVM_DIR="$$HOME/.nvm"; \
[ -s "$$NVM_DIR/nvm.sh" ] && . "$$NVM_DIR/nvm.sh"; \
if [ -f apps/extension/.nvmrc ]; then nvm use --silent $$(cat apps/extension/.nvmrc); fi
endef

setup: setup-extension setup-server

setup-extension:
	@$(NVM_HOOK); cd apps/extension && pnpm install

setup-server:
	cd apps/server && uv sync

dev:
	@$(MAKE) -j2 dev-extension dev-server

dev-extension:
	@$(NVM_HOOK); cd apps/extension && pnpm run dev

dev-server:
	cd apps/server && uv run uvicorn main:app --reload --host 127.0.0.1 --port 8000

# M0 — synthesize candidate English voices to apps/server/samples/
voice-proof:
	cd apps/server && uv run python scripts/voice_proof.py

voice-proof-smoke:
	cd apps/server && uv run python scripts/voice_proof.py --smoke-only

# M1 — POST /tts against a running local server (make dev-server first)
tts-proof:
	cd apps/server && uv run python scripts/tts_proof.py
