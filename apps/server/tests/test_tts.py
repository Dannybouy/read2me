"""Walking-skeleton tests for POST /tts (fake Engine — no Kokoro load)."""

from __future__ import annotations

import asyncio
import io
import json
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient
from httpx import ASGITransport, AsyncClient

from engine import SAMPLE_RATE, SynthesisResult, WordTiming, extract_word_timings
from main import create_app, get_engine


class FakeEngine:
    """Deterministic Engine stand-in for HTTP-layer tests."""

    def __init__(self, *, delay_s: float = 0.0) -> None:
        self.delay_s = delay_s
        self.calls: list[tuple[str, str, float]] = []
        self._inflight = 0
        self.max_inflight = 0
        self._counter_lock = threading.Lock()

    def synthesize(self, text: str, voice: str, speed: float) -> SynthesisResult:
        with self._counter_lock:
            self._inflight += 1
            self.max_inflight = max(self.max_inflight, self._inflight)
        try:
            self.calls.append((text, voice, speed))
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

    assert fake_engine.calls == [("Hello from Read2Me", "af_heart", 1.0)]


def test_tts_passes_explicit_voice(client) -> None:
    test_client, fake_engine, _ = client
    response = test_client.post(
        "/tts",
        json={"text": "Hi", "voice": "am_michael"},
    )
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("audio/wav")
    assert fake_engine.calls == [("Hi", "am_michael", 1.0)]


@pytest.mark.parametrize("text", ["", "   ", "\n\t"])
def test_tts_rejects_empty_or_whitespace_text(client, text: str) -> None:
    test_client, fake_engine, _ = client
    response = test_client.post("/tts", json={"text": text})
    assert response.status_code == 422
    assert "detail" in response.json()
    assert fake_engine.calls == []


def test_tts_rejects_text_over_5000_chars(client) -> None:
    test_client, fake_engine, _ = client
    response = test_client.post("/tts", json={"text": "x" * 5001})
    assert response.status_code == 422
    assert "detail" in response.json()
    assert fake_engine.calls == []


def test_tts_rejects_unknown_voice(client) -> None:
    test_client, fake_engine, _ = client
    response = test_client.post(
        "/tts",
        json={"text": "Hi", "voice": "not_a_real_voice"},
    )
    assert response.status_code == 422
    assert "detail" in response.json()
    assert fake_engine.calls == []


def test_tts_synthesis_failure_returns_500(fake_engine: FakeEngine) -> None:
    class BoomEngine(FakeEngine):
        def synthesize(self, text: str, voice: str, speed: float) -> SynthesisResult:
            raise RuntimeError("kokoro blew up")

    application = create_app(engine_factory=lambda: BoomEngine())
    with TestClient(application) as test_client:
        response = test_client.post("/tts", json={"text": "Hi"})

    assert response.status_code == 500
    assert "detail" in response.json()


def test_tts_engine_unavailable_returns_503(fake_engine: FakeEngine) -> None:
    application = create_app(engine_factory=lambda: fake_engine)

    with TestClient(application) as test_client:
        test_client.app.state.engine = None
        response = test_client.post("/tts", json={"text": "Hi"})

    assert response.status_code == 503
    body = response.json()
    assert "detail" in body


def test_voice_constants_defined_once_in_engine() -> None:
    import importlib.util

    from engine import ALLOWED_VOICES, DEFAULT_VOICE
    from main import TtsRequest

    assert TtsRequest.model_fields["voice"].default == DEFAULT_VOICE
    assert DEFAULT_VOICE in ALLOWED_VOICES

    proof_path = Path(__file__).resolve().parents[1] / "scripts" / "voice_proof.py"
    spec = importlib.util.spec_from_file_location("voice_proof", proof_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    assert module.run_batch.__defaults__[0] is ALLOWED_VOICES
    assert module.smoke_check.__defaults__[0] is ALLOWED_VOICES


def test_engine_dependency_can_be_overridden(fake_engine: FakeEngine) -> None:
    other = FakeEngine()
    application = create_app(engine_factory=lambda: fake_engine)
    application.dependency_overrides[get_engine] = lambda: other

    with TestClient(application) as test_client:
        response = test_client.post("/tts", json={"text": "override me"})

    assert response.status_code == 200
    assert other.calls == [("override me", "af_heart", 1.0)]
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


def test_openapi_documents_tts_request_schema(client) -> None:
    test_client, _, _ = client
    response = test_client.get("/openapi.json")
    assert response.status_code == 200
    spec = response.json()
    assert "/tts" in spec["paths"]
    post = spec["paths"]["/tts"]["post"]
    assert "application/json" in post["requestBody"]["content"]
    schema_ref = post["requestBody"]["content"]["application/json"]["schema"]
    assert schema_ref.get("$ref") or "properties" in schema_ref
    # Resolve component schema when using $ref.
    if "$ref" in schema_ref:
        name = schema_ref["$ref"].rsplit("/", 1)[-1]
        props = spec["components"]["schemas"][name]["properties"]
    else:
        props = schema_ref["properties"]
    assert "text" in props
    assert "voice" in props
    assert "audio/wav" in post["responses"]["200"]["content"]


@pytest.mark.slow
def test_tts_real_engine_returns_nonempty_wav() -> None:
    """Opt-in: loads Kokoro. Run with: pytest -m slow."""
    application = create_app()
    with TestClient(application) as test_client:
        response = test_client.post("/tts", json={"text": "Hello from Read2Me."})

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("audio/wav")
    assert len(response.content) > 0
    data, rate = sf.read(io.BytesIO(response.content), dtype="int16")
    assert rate == SAMPLE_RATE
    assert data.ndim == 1
    assert data.size > 0


def test_extract_word_timings_merges_subtokens_and_maps_offsets() -> None:
    text = "Hello, Read2Me works!"
    tokens = [
        SimpleNamespace(text="Hello", whitespace="", start_ts=0.1, end_ts=0.4),
        SimpleNamespace(text=",", whitespace=" ", start_ts=0.4, end_ts=0.45),
        SimpleNamespace(text="Read", whitespace="", start_ts=0.5, end_ts=0.7),
        SimpleNamespace(text="2", whitespace="", start_ts=0.7, end_ts=0.8),
        SimpleNamespace(text="Me", whitespace=" ", start_ts=0.8, end_ts=1.0),
        SimpleNamespace(text="works", whitespace="", start_ts=1.05, end_ts=1.4),
        SimpleNamespace(text="!", whitespace="", start_ts=1.4, end_ts=1.5),
    ]

    timings, cursor = extract_word_timings(text, tokens, time_offset_s=1.0)
    assert cursor == len("Hello, Read2Me works")
    assert timings == [
        WordTiming(word="Hello", start=1.1, end=1.4, char_start=0, char_end=5),
        WordTiming(word="Read2Me", start=1.5, end=2.0, char_start=7, char_end=14),
        WordTiming(word="works", start=2.05, end=2.4, char_start=15, char_end=20),
    ]


def test_tts_includes_word_timings_header_when_available() -> None:
    class TimedEngine(FakeEngine):
        def synthesize(self, text: str, voice: str, speed: float) -> SynthesisResult:
            audio = np.zeros(SAMPLE_RATE // 10, dtype=np.float32)
            return SynthesisResult(
                audio=audio,
                sample_rate=SAMPLE_RATE,
                timings=(
                    WordTiming(word="Hello", start=0.1, end=0.4, char_start=0, char_end=5),
                ),
            )

    application = create_app(engine_factory=lambda: TimedEngine())
    with TestClient(application) as test_client:
        response = test_client.post("/tts", json={"text": "Hello"})

    assert response.status_code == 200
    assert "x-read2me-timings" in response.headers
    parsed = json.loads(response.headers["x-read2me-timings"])
    assert parsed == [{"w": "Hello", "s": 0.1, "e": 0.4, "cs": 0, "ce": 5}]


def test_debug_word_endpoint_prints_transcript(client, capsys) -> None:
    test_client, _, _ = client
    r1 = test_client.post("/debug/word", json={"word": "Hello", "new_block": True})
    r2 = test_client.post("/debug/word", json={"word": "world"})
    r3 = test_client.post("/debug/word", json={"done": True})

    assert r1.status_code == 204
    assert r2.status_code == 204
    assert r3.status_code == 204
    captured = capsys.readouterr()
    assert "[read2me] Hello world " in captured.out


@pytest.mark.parametrize("speed", [0.5, 1.3, 2.5])
def test_speed_forwarded(client, speed: float) -> None:
    http, engine, _ = client
    assert http.post("/tts", json={"text": "Hi", "speed": speed}).status_code == 200
    assert engine.calls == [("Hi", "af_heart", speed)]


@pytest.mark.parametrize("speed", [0.49, 2.51])
def test_invalid_speed(client, speed: float) -> None:
    http, engine, _ = client
    assert http.post("/tts", json={"text": "Hi", "speed": speed}).status_code == 422
    assert not engine.calls


def test_voices(client) -> None:
    http, _, _ = client
    assert http.get("/voices").json() == {
        "default": "af_heart",
        "voices": [
            {"id": "af_heart", "name": "Heart", "description": "Warm · US Female"},
            {"id": "af_bella", "name": "Bella", "description": "Bright · US Female"},
            {"id": "af_nicole", "name": "Nicole", "description": "Soft · US Female"},
            {"id": "af_aoede", "name": "Aoede", "description": "Clear · US Female"},
            {"id": "am_michael", "name": "Michael", "description": "Deep · US Male"},
            {"id": "am_fenrir", "name": "Fenrir", "description": "Crisp · US Male"},
            {"id": "am_puck", "name": "Puck", "description": "Lively · US Male"},
        ],
    }


def test_engine_validates_and_passes_native_speed() -> None:
    from unittest.mock import Mock
    from engine import Engine

    engine = Engine.__new__(Engine)
    engine._pipeline = Mock(return_value=[SimpleNamespace(audio=[0.0])])
    engine.synthesize("Hi", "af_heart", 1.5)
    engine._pipeline.assert_called_once_with("Hi", voice="af_heart", speed=1.5)
    with pytest.raises(ValueError, match="speed"):
        engine.synthesize("Hi", "af_heart", 2.6)
