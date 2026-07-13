"""Kokoro-backed Engine: text + voice → audio."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from kokoro import KPipeline


SAMPLE_RATE = 24_000
DEFAULT_VOICE = "af_heart"
MAX_TEXT_LENGTH = 5_000

# American English (lang_code='a') — M0 audition set; /tts allow-list.
ALLOWED_VOICES: tuple[str, ...] = (
    DEFAULT_VOICE,
    "af_bella",
    "af_nicole",
    "af_aoede",
    "am_michael",
    "am_fenrir",
    "am_puck",
)


@dataclass(frozen=True)
class SynthesisResult:
    """Audio returned by the Engine."""

    audio: np.ndarray
    sample_rate: int = SAMPLE_RATE


class Engine:
    """Launch Engine adapter (Kokoro-82M, American English)."""

    def __init__(self, lang_code: str = "a") -> None:
        try:
            self._pipeline = KPipeline(
                lang_code=lang_code,
                repo_id="hexgrad/Kokoro-82M",
            )
        except Exception as exc:  # noqa: BLE001 — surface load failures clearly
            raise RuntimeError(
                f"Failed to load Kokoro Engine (lang_code={lang_code!r}): {exc}"
            ) from exc

    def synthesize(self, text: str, voice: str) -> SynthesisResult:
        """Synthesize `text` with `voice` into a single audio buffer."""
        if not text.strip():
            raise ValueError("text must be non-empty")
        if not voice.strip():
            raise ValueError("voice must be non-empty")

        chunks: list[np.ndarray] = []
        try:
            for _gs, _ps, audio in self._pipeline(text, voice=voice):
                if audio is None:
                    continue
                chunk = np.asarray(audio, dtype=np.float32)
                if chunk.size:
                    chunks.append(chunk)
        except Exception as exc:  # noqa: BLE001
            raise RuntimeError(
                f"Kokoro synthesis failed for voice={voice!r}: {exc}"
            ) from exc

        if not chunks:
            raise RuntimeError(
                f"Kokoro returned no audio for voice={voice!r} "
                f"(check that the voice id exists for lang_code='a')"
            )

        return SynthesisResult(
            audio=np.concatenate(chunks),
            sample_rate=SAMPLE_RATE,
        )
