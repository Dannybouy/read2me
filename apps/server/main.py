"""Read2Me TTS server: Engine behind POST /tts."""

from __future__ import annotations

import asyncio
import io
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from typing import Annotated

import soundfile as sf
from fastapi import Depends, FastAPI, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field

from engine import DEFAULT_VOICE, Engine, SynthesisResult

EngineFactory = Callable[[], Engine]


class TtsRequest(BaseModel):
    text: str
    voice: str = Field(default=DEFAULT_VOICE)


def get_engine(request: Request) -> Engine:
    """Resolve the Engine stored on app.state (overridable in tests)."""
    return request.app.state.engine


def create_app(*, engine_factory: EngineFactory | None = None) -> FastAPI:
    """Build the FastAPI app; `engine_factory` lets tests inject a fake Engine."""
    factory = engine_factory or Engine

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        # Loud crash on load failure — do not boot a broken server.
        app.state.engine = factory()
        app.state.synth_lock = asyncio.Lock()
        yield

    application = FastAPI(lifespan=lifespan)

    @application.get("/health")
    def health() -> dict[str, bool]:
        return {"ok": True}

    @application.post("/tts")
    async def tts(
        payload: TtsRequest,
        engine: Annotated[Engine, Depends(get_engine)],
    ) -> Response:
        lock: asyncio.Lock = application.state.synth_lock

        def _synthesize() -> SynthesisResult:
            return engine.synthesize(payload.text, payload.voice)

        async with lock:
            result = await asyncio.to_thread(_synthesize)

        buf = io.BytesIO()
        sf.write(
            buf,
            result.audio,
            result.sample_rate,
            format="WAV",
            subtype="PCM_16",
        )
        return Response(content=buf.getvalue(), media_type="audio/wav")

    return application


app = create_app()
