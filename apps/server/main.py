"""Read2Me TTS server: Engine behind POST /tts."""

from __future__ import annotations

import asyncio
import io
import json
import logging
import sys
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from typing import Annotated

import soundfile as sf
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field, field_validator

from engine import (
    ALLOWED_VOICES,
    DEFAULT_SPEED,
    DEFAULT_VOICE,
    MAX_SPEED,
    MAX_TEXT_LENGTH,
    MIN_SPEED,
    VOICE_CATALOG,
    Engine,
    SynthesisResult,
)

EngineFactory = Callable[[], Engine]

# --- TEMPORARY DEBUG TRANSCRIPT (safe to delete once word-sync verification is done) ---
class _DebugWordPayload(BaseModel):
    word: str = ""
    new_block: bool = False
    done: bool = False


class _SuppressDebugWordAccessLog(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        return "/debug/word" not in record.getMessage()


def _install_debug_access_filter() -> None:
    access_logger = logging.getLogger("uvicorn.access")
    if not any(isinstance(f, _SuppressDebugWordAccessLog) for f in access_logger.filters):
        access_logger.addFilter(_SuppressDebugWordAccessLog())


def _print_debug_word(payload: _DebugWordPayload) -> None:
    if payload.done:
        sys.stdout.write("\n")
        sys.stdout.flush()
        return
    if payload.new_block:
        sys.stdout.write("\n[read2me] ")
    if payload.word:
        sys.stdout.write(f"{payload.word} ")
    sys.stdout.flush()
# --- END TEMPORARY DEBUG TRANSCRIPT ---


class TtsRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=MAX_TEXT_LENGTH)
    voice: str = Field(default=DEFAULT_VOICE)
    speed: float = Field(default=DEFAULT_SPEED, ge=MIN_SPEED, le=MAX_SPEED)

    @field_validator("text")
    @classmethod
    def text_not_whitespace_only(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("text must not be whitespace-only")
        return value

    @field_validator("voice")
    @classmethod
    def voice_must_be_allowed(cls, value: str) -> str:
        if value not in ALLOWED_VOICES:
            raise ValueError(
                f"voice must be one of {list(ALLOWED_VOICES)}; got {value!r}"
            )
        return value


def get_engine(request: Request) -> Engine:
    """Resolve the Engine stored on app.state (overridable in tests)."""
    engine = getattr(request.app.state, "engine", None)
    if engine is None:
        raise HTTPException(status_code=503, detail="Engine not ready")
    return engine


def create_app(*, engine_factory: EngineFactory | None = None) -> FastAPI:
    """Build the FastAPI app; `engine_factory` lets tests inject a fake Engine."""
    factory = engine_factory or Engine

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        # Loud crash on load failure — do not boot a broken server.
        _install_debug_access_filter()
        app.state.engine = factory()
        app.state.synth_lock = asyncio.Lock()
        yield

    application = FastAPI(lifespan=lifespan)

    @application.get("/health")
    def health() -> dict[str, bool]:
        return {"ok": True}

    @application.get("/voices")
    def voices() -> dict[str, str | list[dict[str, str]]]:
        return {
            "default": DEFAULT_VOICE,
            "voices": [
                {"id": v.id, "name": v.name, "description": v.description}
                for v in VOICE_CATALOG
            ],
        }

    @application.post(
        "/tts",
        responses={
            200: {
                "content": {"audio/wav": {}},
                "description": "Synthesized speech as 16-bit PCM WAV (mono, 24 kHz)",
            },
            422: {"description": "Invalid request body"},
            503: {"description": "Engine not ready"},
            500: {"description": "Unexpected synthesis failure"},
        },
    )
    async def tts(
        payload: TtsRequest,
        engine: Annotated[Engine, Depends(get_engine)],
    ) -> Response:
        lock: asyncio.Lock = application.state.synth_lock

        def _synthesize() -> SynthesisResult:
            return engine.synthesize(payload.text, payload.voice, payload.speed)

        try:
            async with lock:
                result = await asyncio.to_thread(_synthesize)
        except Exception as exc:  # noqa: BLE001 — map unexpected synthesis errors
            raise HTTPException(status_code=500, detail=str(exc)) from exc

        buf = io.BytesIO()
        sf.write(
            buf,
            result.audio,
            result.sample_rate,
            format="WAV",
            subtype="PCM_16",
        )
        headers: dict[str, str] = {}
        if result.timings:
            compact = [
                {
                    "w": t.word,
                    "s": t.start,
                    "e": t.end,
                    "cs": t.char_start,
                    "ce": t.char_end,
                }
                for t in result.timings
            ]
            # ensure_ascii=True keeps the header strictly ASCII-safe for HTTP/Starlette.
            headers["X-Read2Me-Timings"] = json.dumps(
                compact, ensure_ascii=True, separators=(",", ":")
            )
        return Response(content=buf.getvalue(), media_type="audio/wav", headers=headers)

    # TEMPORARY DEBUG ENDPOINT (safe to delete later)
    @application.post("/debug/word", status_code=204, include_in_schema=False)
    def debug_word(payload: _DebugWordPayload) -> Response:
        _print_debug_word(payload)
        return Response(status_code=204)

    return application


app = create_app()
