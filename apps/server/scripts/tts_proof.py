"""POST /tts against a running server and write the returned WAV to disk."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import httpx

# Allow `uv run python scripts/tts_proof.py` from apps/server/
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from engine import DEFAULT_VOICE

DEFAULT_BASE_URL = "http://127.0.0.1:8000"
DEFAULT_TEXT = (
    "Read2Me is a local read-aloud tool that speaks web pages on your laptop."
)
DEFAULT_OUTPUT = Path(__file__).resolve().parents[1] / "samples" / "tts_proof.wav"


def run_proof(
    *,
    base_url: str,
    text: str,
    voice: str | None,
    output: Path,
    client: httpx.Client | None = None,
) -> Path:
    """POST text to /tts and write the WAV body to `output`. Returns the path."""
    payload: dict[str, str] = {"text": text}
    if voice is not None:
        payload["voice"] = voice

    url = base_url.rstrip("/") + "/tts"
    owns_client = client is None
    http = client or httpx.Client(timeout=120.0)
    try:
        try:
            response = http.post(url, json=payload)
            response.raise_for_status()
        except httpx.HTTPError as exc:
            raise RuntimeError(f"/tts request failed: {exc}") from exc
    finally:
        if owns_client:
            http.close()

    content_type = response.headers.get("content-type", "")
    if not content_type.startswith("audio/wav"):
        raise RuntimeError(
            f"expected Content-Type audio/wav, got {content_type!r}"
        )
    if not response.content:
        raise RuntimeError("empty WAV body from /tts")

    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_bytes(response.content)
    print(f"wrote {output} ({len(response.content)} bytes)")
    return output


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--base-url",
        default=DEFAULT_BASE_URL,
        help=f"Server origin (default: {DEFAULT_BASE_URL})",
    )
    parser.add_argument("--text", default=DEFAULT_TEXT, help="Text to synthesize")
    parser.add_argument(
        "--voice",
        default=None,
        help=f"Voice id (default: server default {DEFAULT_VOICE!r})",
    )
    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT,
        help=f"WAV output path (default: {DEFAULT_OUTPUT})",
    )
    args = parser.parse_args(argv)

    try:
        run_proof(
            base_url=args.base_url,
            text=args.text,
            voice=args.voice,
            output=args.output,
        )
    except RuntimeError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
