# ADR 0001: Standalone CLI

## Status

Accepted

## Context

The manifest producer needs to scan arbitrary repositories without coupling to
any existing project, language runtime, or downstream storage/query stack.

## Decision

`repospectra` is a standalone repository and CLI: Node `>=20` runtime (pnpm for
development; native TypeScript tests/`pnpm dev` require Node `>=22.6`), ESM
TypeScript, strict zod schema/config validation, and runtime dependencies limited
to `zod`, `yaml`, `smol-toml`, and `fast-xml-parser`. It reads repositories and
writes manifest files only: no storage, vectorization, LLM integration, MCP
server, code execution, or network access in v1.

Detectors and renderers are in-repo registries; runtime third-party plugins are
out of scope. JSON and Markdown are the v1 renderers; `chunks` NDJSON is future
work. The CLI exposes `scan`, `init`, and `validate` with exit codes `0`
success, `1` fatal/usage/stale `--check`/init refusal, and `2` invalid
config/manifest or unknown format. The built artifact is `dist/cli.js` with a
`repospectra` bin entry.
