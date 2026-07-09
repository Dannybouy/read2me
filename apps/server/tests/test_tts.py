"""Walking-skeleton tests for POST /tts (fake Engine — no Kokoro load)."""

from __future__ import annotations

import asyncio
import io
import threading
import time

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient
from httpx import ASGITransport, AsyncClient

from engine import SAMPLE_RATE, SynthesisResult
from main import create_app, get_engine


class FakeEngine:
    """Deterministic Engine stand-in for HTTP-layer tests."""

    def __init__(self, *, delay_s: float = 0.0) -> None:
        self.delay_s = delay_s
        self.calls: list[tuple[str, str]] = []
        self._inflight = 0
        self.max_inflight = 0
        self._counter_lock = threading.Lock()

    def synthesize(self, text: str, voice: str) -> SynthesisResult:
        with self._counter_lock:
            self._inflight += 1
            self.max_inflight = max(self.max_inflight, self._inflight)
        try:
            self.calls.append((text, voice))
            if self.delay_s:
                time.sleep(self.delay_s)
            # 100 ms of silence at 24 kHz — valid mono float PCM for WAV encode.
            audio = np.zeros(SAMPLE_RATE // 10, dtype=np.float32)
            return SynthesisResult(audio=audio, sample_rate=SAMPLE_RATE)
        finally:
            with self._counter_lock:
                self._inflight -= 1


@pytest.fixture
def fake_engine() -> FakeEngine:
    return FakeEngine()


@pytest.fixture
def client(fake_engine: FakeEngine):
    application = create_app(engine_factory=lambda: fake_engine)
    with TestClient(application) as test_client:
        yield test_client, fake_engine, application


def test_health_still_ok(client) -> None:
    test_client, _, _ = client
    response = test_client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"ok": True}


def test_tts_returns_wav_with_default_voice(client) -> None:
    test_client, fake_engine, _ = client
    response = test_client.post("/tts", json={"text": "Hello from Read2Me"})

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("audio/wav")
    assert len(response.content) > 0

    data, rate = sf.read(io.BytesIO(response.content), dtype="int16")
    assert rate == SAMPLE_RATE
    assert data.ndim == 1  # mono
    assert data.dtype == np.int16
    assert data.size > 0

    assert fake_engine.calls == [("Hello from Read2Me", "af_heart")]


def test_tts_passes_explicit_voice(client) -> None:
    test_client, fake_engine, _ = client
    response = test_client.post(
        "/tts",
        json={"text": "Hi", "voice": "am_michael"},
    )
    assert response.status_code == 200
    assert fake_engine.calls == [("Hi", "am_michael")]


def test_engine_dependency_can_be_overridden(fake_engine: FakeEngine) -> None:
    other = FakeEngine()
    application = create_app(engine_factory=lambda: fake_engine)
    application.dependency_overrides[get_engine] = lambda: other

    with TestClient(application) as test_client:
        response = test_client.post("/tts", json={"text": "override me"})

    assert response.status_code == 200
    assert other.calls == [("override me", "af_heart")]
    assert fake_engine.calls == []


@pytest.mark.asyncio
async def test_concurrent_tts_serialized() -> None:
    slow = FakeEngine(delay_s=0.05)
    application = create_app(engine_factory=lambda: slow)
    transport = ASGITransport(app=application)

    async with application.router.lifespan_context(application):
        async with AsyncClient(transport=transport, base_url="http://test") as ac:
            results = await asyncio.gather(
                *[ac.post("/tts", json={"text": f"chunk {i}"}) for i in range(3)]
            )

    assert all(r.status_code == 200 for r in results)
    assert slow.max_inflight == 1


def test_engine_load_failure_aborts_startup() -> None:
    def boom() -> FakeEngine:
        raise RuntimeError("Failed to load Kokoro Engine: boom")

    application = create_app(engine_factory=boom)
    with pytest.raises(RuntimeError, match="Failed to load Kokoro Engine"):
        with TestClient(application):
            pass


@pytest.mark.asyncio
async def test_tts_does_not_block_event_loop() -> None:
    slow = FakeEngine(delay_s=0.2)
    application = create_app(engine_factory=lambda: slow)
    transport = ASGITransport(app=application)

    async with application.router.lifespan_context(application):
        async with AsyncClient(transport=transport, base_url="http://test") as ac:
            tts_task = asyncio.create_task(
                ac.post("/tts", json={"text": "long synth"})
            )
            await asyncio.sleep(0.05)
            health = await ac.get("/health")
            tts = await tts_task

    assert health.status_code == 200
    assert health.json() == {"ok": True}
    assert tts.status_code == 200
