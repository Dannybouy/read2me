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

    "When you're stuck on a bug, ChatGPT can fix it in 30 seconds. You paste the code, it works, and you move on. It feels productive, and a lot of the time it is. But there's a version of this that quietly backfires. A few months in, you've built some real projects, yet you still can't write a for loop without AI. You've learned to use the tool without learning to code. I see it in our Discord most weeks. Someone pastes a block of code and asks the community to explain what it does. You can usually tell from the wording that they didn't write it and don't follow it: an AI wrote it for them, and now they're asking other people to make sense of it. When that happens, we usually say the same thing. You've skipped too far ahead. Leaning on AI like this feels faster now, but it sets your learning back. AI can speed up your learning. But the same tool that explains a tricky concept can just as easily let you skip understanding it. For beginners that's a real risk, because you don't yet know what you don't know. So here's the approach we'd recommend: use AI to learn faster without handing over your thinking. We'll cover the tools worth using, the one principle that separates learning from dependency, what to use AI for as your skills grow, and how to check whether you're on track. An AI coding assistant is a tool that uses AI to help you write, understand, and debug code. They range from chatbots like ChatGPT that answer programming questions, to editor integrations like GitHub Copilot that suggest code as you type, to full editors like Cursor that can change whole codebases for you. For beginners, these tools can speed up learning by explaining concepts, catching errors, and showing you how experienced developers approach a problem. They can also hold your learning back if you use them to produce code you don't understand. What matters most is how you use them, and it comes down to one principle. Ask, don't copy. Think of AI as a tutor you can ask anything, not a vending machine for finished code. Before any line it suggests goes into your project, you should be able to explain what it does. Good prompts start with Explain,Why, How, or What happens if. The test: if you can't explain it back to someone else, don't use it yet. This works because it keeps you doing the work of learning. When you explain something in your own words, or pull an idea back out of memory instead of rereading it, it sticks better than skimming a solution does. Learning researchers call these retrieval practice and elaboration, and they're some of the most reliable techniques we have. Ask-don't-copy builds both into how you work. The moment you paste in code you don't understand, your skills start slipping."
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
