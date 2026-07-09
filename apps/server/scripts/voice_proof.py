"""M0 voice proof: same English sample → one WAV per candidate voice."""

from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

import soundfile as sf

# Allow `uv run python scripts/voice_proof.py` from apps/server/
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from engine import Engine

SAMPLE_TEXT = (
    "Read2Me is a local read-aloud tool that speaks web pages on your laptop. "
    "This sample is long enough to judge pacing, clarity, and whether the voice "
    "stays pleasant over a short paragraph."
)

# Launch default (M0 audition). M1 /tts should use this until overridden.
DEFAULT_VOICE = "af_heart"

# American English (lang_code='a') — mix of top-graded voices for audition.
CANDIDATE_VOICES = (
    DEFAULT_VOICE,
    "af_bella",
    "af_nicole",
    "af_aoede",
    "am_michael",
    "am_fenrir",
    "am_puck",
)

OUTPUT_DIR = Path(__file__).resolve().parents[1] / "samples"


def _output_path(voice: str) -> Path:
    return OUTPUT_DIR / f"{voice}.wav"


def run_batch(voices: tuple[str, ...] = CANDIDATE_VOICES) -> int:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    written: list[tuple[str, Path, float]] = []

    print("Loading Engine (cold start)…", flush=True)
    t0 = time.perf_counter()
    try:
        engine = Engine()
    except RuntimeError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    cold_start_s = time.perf_counter() - t0
    print(f"cold_start_s={cold_start_s:.2f}", flush=True)

    for voice in voices:
        path = _output_path(voice)
        print(f"Synthesizing voice={voice!r}…", flush=True)
        t1 = time.perf_counter()
        try:
            result = engine.synthesize(SAMPLE_TEXT, voice)
            sf.write(path, result.audio, result.sample_rate)
        except (ValueError, RuntimeError, OSError) as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 1
        synth_s = time.perf_counter() - t1
        written.append((voice, path, synth_s))
        print(f"  wrote {path} ({path.stat().st_size} bytes) synth_s={synth_s:.2f}")

    print()
    print("voice → file")
    for voice, path, synth_s in written:
        print(f"  {voice} → {path}  (synth_s={synth_s:.2f})")
    print(f"cold_start_s={cold_start_s:.2f} (model load, once)")
    if written:
        avg = sum(s for _, _, s in written) / len(written)
        print(f"avg_synth_s={avg:.2f} (post-load, per voice)")

    return smoke_check(voices)


def smoke_check(voices: tuple[str, ...] = CANDIDATE_VOICES) -> int:
    """Fail if any expected sample is missing or empty."""
    missing: list[str] = []
    for voice in voices:
        path = _output_path(voice)
        if not path.is_file() or path.stat().st_size == 0:
            missing.append(f"{voice} ({path})")

    if missing:
        print("smoke check FAILED — missing or empty:", file=sys.stderr)
        for item in missing:
            print(f"  - {item}", file=sys.stderr)
        return 1

    print(f"smoke check OK ({len(voices)} files)")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--smoke-only",
        action="store_true",
        help="Only verify existing sample files; do not synthesize",
    )
    args = parser.parse_args()

    if args.smoke_only:
        return smoke_check()
    return run_batch()


if __name__ == "__main__":
    raise SystemExit(main())
