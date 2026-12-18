# ADR 0002: Config Filename and Scope

## Status

Accepted

## Context

A config file name that matched the output file name would collide or confuse
tooling. The config also needs to carry optional predefined system identity and
collection-scope controls without weakening fail-fast validation.

## Decision

The config file is `repospectra.config.json` (in the scan root by default, or an
explicit `--config <file>` resolved against the cwd that must exist). Output
defaults to `repospectra.json` (canonical) and `repospectra.md`
(embedding-friendly) under `output.dir`, with paths resolved inside the scan
root. The schema is strict: unknown keys, formats, and detector names are fatal
(exit `2`), as are invalid globs and output path escapes. `init` writes a
minimal default config and never overwrites without `--force`.

Additive config controls: optional `system.id`, `system.name`, and
`system.description` override derived identity (config wins, description is
redacted and capped like README-derived text); optional `include` globs form a
repository-relative allowlist applied at file-index time with `ignore` winning;
`detectors` booleans gate ecosystem detectors and shared sub-extractors
(`routes`, `database`, `config`, `docs`); `limits` (`maxFiles`,
`maxFileBytes`) are overridable per run by `--max-files` / `--max-file-bytes`.
Absolute paths and `..` segments in glob/path config are invalid.
