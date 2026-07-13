"""Tests for the /tts HTTP proof script (mocked client — no live server)."""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import httpx
import pytest

_PROOF_PATH = Path(__file__).resolve().parents[1] / "scripts" / "tts_proof.py"
_spec = importlib.util.spec_from_file_location("tts_proof", _PROOF_PATH)
assert _spec is not None and _spec.loader is not None
_tts_proof = importlib.util.module_from_spec(_spec)
sys.modules["tts_proof"] = _tts_proof
_spec.loader.exec_module(_tts_proof)
run_proof = _tts_proof.run_proof


def test_run_proof_writes_nonempty_wav(tmp_path: Path) -> None:
    wav_bytes = b"RIFF" + b"\x00" * 40
    output = tmp_path / "out.wav"

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/tts"
        assert request.method == "POST"
        return httpx.Response(
            200,
            content=wav_bytes,
            headers={"content-type": "audio/wav"},
        )

    with httpx.Client(
        transport=httpx.MockTransport(handler),
        base_url="http://test",
    ) as client:
        path = run_proof(
            base_url="http://test",
            text="Hello",
            voice=None,
            output=output,
            client=client,
        )

    assert path == output
    assert output.read_bytes() == wav_bytes


def test_run_proof_rejects_non_wav(tmp_path: Path) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=b"{}",
            headers={"content-type": "application/json"},
        )

    with httpx.Client(
        transport=httpx.MockTransport(handler),
        base_url="http://test",
    ) as client:
        with pytest.raises(RuntimeError, match="audio/wav"):
            run_proof(
                base_url="http://test",
                text="Hello",
                voice="af_heart",
                output=tmp_path / "out.wav",
                client=client,
            )
