# 0001 — Polyglot monorepo: Python TTS server behind a stable local HTTP API

Date: 2026-07-06
Status: accepted

## Context

Read2Me is a Chrome extension (TypeScript) that reads web content aloud using a TTS
model running locally on the developer's laptop (Apple M1, 16 GB). Two stacks were
considered for the backend:

- **All-TypeScript**: `kokoro-js` (Kokoro-82M ONNX via onnxruntime) in a Node server,
  enabling Turborepo, shared types, and a single language.
- **Python server**: the reference habitat for open-source TTS. Nearly every model
  (Kokoro, Piper, XTTS, Chatterbox, and whatever comes next) ships Python-first;
  only a minority ever get ONNX/JS runtimes.

The overriding project value is the freedom to swap in a better local model whenever
one appears.

## Decision

The TTS server is **Python**, and the repo is a **plain folder monorepo**
(`extension/` + `server/`) with no cross-language build orchestrator. Turborepo was
rejected because it only orchestrates JS/TS workspaces and would add tooling without
benefit in a polyglot repo.

The extension depends only on a **stable local HTTP API** exposed by the server —
never on the model or its runtime. Swapping TTS models (or even rewriting the server
in another language) must not require extension changes.

## Consequences

- Any HuggingFace/local TTS model can be adopted by changing only the server.
- No shared type definitions across the language boundary; the HTTP API contract is
  the single source of truth and must be kept small and documented.
- Two toolchains to maintain (npm + Python env), acceptable for a single-user project.
