"""Kokoro-backed Engine: text + voice → audio + word timings."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

import numpy as np
from kokoro import KPipeline


SAMPLE_RATE = 24_000
DEFAULT_VOICE = "af_heart"
MAX_TEXT_LENGTH = 5_000

MIN_SPEED = 0.5
MAX_SPEED = 2.5
DEFAULT_SPEED = 1.0


@dataclass(frozen=True)
class VoiceInfo:
    id: str
    name: str
    description: str


VOICE_CATALOG = (
    VoiceInfo(DEFAULT_VOICE, "Heart", "Warm · US Female"),
    VoiceInfo("af_bella", "Bella", "Bright · US Female"),
    VoiceInfo("af_nicole", "Nicole", "Soft · US Female"),
    VoiceInfo("af_aoede", "Aoede", "Clear · US Female"),
    VoiceInfo("am_michael", "Michael", "Deep · US Male"),
    VoiceInfo("am_fenrir", "Fenrir", "Crisp · US Male"),
    VoiceInfo("am_puck", "Puck", "Lively · US Male"),
)
ALLOWED_VOICES = tuple(voice.id for voice in VOICE_CATALOG)

_WORD_CHAR_RE = re.compile(r"[A-Za-z0-9]")
_EDGE_PUNCT_RE = re.compile(r"^[^A-Za-z0-9]+|[^A-Za-z0-9]+$")


@dataclass(frozen=True)
class WordTiming:
    """Word-level timestamp relative to the start of the synthesized audio."""

    word: str
    start: float
    end: float
    char_start: int
    char_end: int


@dataclass(frozen=True)
class SynthesisResult:
    """Audio (and optional word timings) returned by the Engine."""

    audio: np.ndarray
    sample_rate: int = SAMPLE_RATE
    timings: tuple[WordTiming, ...] = ()


def extract_word_timings(
    source_text: str,
    tokens: list[Any] | None,
    *,
    time_offset_s: float = 0.0,
    search_cursor: int = 0,
) -> tuple[list[WordTiming], int]:
    """Merge Kokoro sub-tokens into whole words with audio timestamps and source char spans."""
    if not tokens:
        return [], search_cursor

    # Group contiguous sub-tokens separated by empty whitespace (e.g. "Read"+"2"+"Me" → "Read2Me").
    runs: list[list[Any]] = []
    current_run: list[Any] = []
    for tok in tokens:
        current_run.append(tok)
        ws = getattr(tok, "whitespace", "") or ""
        if ws:
            runs.append(current_run)
            current_run = []
    if current_run:
        runs.append(current_run)

    timings: list[WordTiming] = []
    cursor = search_cursor
    lower_source = source_text.lower()

    for run in runs:
        # Keep only sub-tokens carrying word characters or inner connectors (like ' or -) between them.
        word_indices = [
            i for i, tok in enumerate(run) if _WORD_CHAR_RE.search(getattr(tok, "text", "") or "")
        ]
        if not word_indices:
            continue

        first_i, last_i = word_indices[0], word_indices[-1]
        core = run[first_i : last_i + 1]
        raw_word = "".join(getattr(tok, "text", "") or "" for tok in core)
        word = _EDGE_PUNCT_RE.sub("", raw_word)
        if not word:
            continue

        starts = [
            float(t.start_ts)
            for t in core
            if getattr(t, "start_ts", None) is not None
        ]
        ends = [
            float(t.end_ts)
            for t in core
            if getattr(t, "end_ts", None) is not None
        ]
        if not starts or not ends:
            continue

        start_s = round(time_offset_s + min(starts), 3)
        end_s = round(time_offset_s + max(ends), 3)
        if end_s < start_s:
            end_s = start_s

        # Locate the word forward in `source_text` to map exact character offsets.
        pos = source_text.find(word, cursor)
        if pos == -1:
            pos = lower_source.find(word.lower(), cursor)
        if pos != -1:
            char_start = pos
            char_end = pos + len(word)
            cursor = char_end
        else:
            char_start = -1
            char_end = -1

        timings.append(
            WordTiming(
                word=word,
                start=start_s,
                end=end_s,
                char_start=char_start,
                char_end=char_end,
            )
        )

    return timings, cursor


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

    def synthesize(self, text: str, voice: str, speed: float = DEFAULT_SPEED) -> SynthesisResult:
        """Synthesize `text` with `voice` into a single audio buffer with word timings."""
        if not text.strip():
            raise ValueError("text must be non-empty")
        if not voice.strip():
            raise ValueError("voice must be non-empty")

        if not MIN_SPEED <= speed <= MAX_SPEED:
            raise ValueError(f"speed must be between {MIN_SPEED} and {MAX_SPEED}")

        chunks: list[np.ndarray] = []
        all_timings: list[WordTiming] = []
        total_samples = 0
        search_cursor = 0

        try:
            for result in self._pipeline(text, voice=voice, speed=speed):
                audio = getattr(result, "audio", None)
                if audio is None:
                    continue
                chunk = np.asarray(audio, dtype=np.float32)
                if not chunk.size:
                    continue

                time_offset_s = total_samples / SAMPLE_RATE
                tokens = getattr(result, "tokens", None)
                chunk_timings, search_cursor = extract_word_timings(
                    text,
                    tokens,
                    time_offset_s=time_offset_s,
                    search_cursor=search_cursor,
                )
                all_timings.extend(chunk_timings)
                chunks.append(chunk)
                total_samples += chunk.size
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
            timings=tuple(all_timings),
        )
