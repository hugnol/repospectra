# repospectra

[![CI](https://github.com/hugnol/repospectra/actions/workflows/ci.yml/badge.svg)](https://github.com/hugnol/repospectra/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js >=20](https://img.shields.io/badge/node-%3E%3D20-5FA04E.svg)](https://nodejs.org/)

Standalone CLI that scans a repository and emits a deterministic manifest
(`repospectra.json` + `repospectra.md`) describing the system for downstream
indexing, search, and Q&A. The manifest is the product: `repospectra` does not
push, embed, store, or query anything.

## Requirements

- Runtime: Node `>=20` for the built CLI (`dist/cli.js`).
- Development: Node `>=22.6` for native TypeScript type stripping used by
  `pnpm test` and `pnpm dev`.
- Package manager: pnpm.

## Install and build

```bash
pnpm install
pnpm build
node dist/cli.js --help
```

`pnpm build` emits `dist/cli.js` with the `repospectra` bin entry. You can also
run `pnpm link --global` to invoke `repospectra` directly, or use
`node src/cli.ts` / `pnpm dev` during development.

## Usage

```text
repospectra scan [dir] [options]
repospectra init [dir] [--force]
repospectra validate <file>
repospectra --version
repospectra --help
```

### `scan`

`scan` defaults to `.`, loads `repospectra.config.json` from the scan root if
present, and writes JSON and Markdown outputs (`repospectra.json`,
`repospectra.md`) under the configured output directory.

| Option                 | Behavior                                                                                                                                                                                                                                  |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--config <file>`      | Use an explicit config file, resolved relative to the current working directory. Must exist.                                                                                                                                              |
| `--format <list>`      | Comma-separated formats (`json`, `markdown`), in output order. Repeatable; duplicates are removed keeping first occurrence. Uses the configured path for that format when present, otherwise `repospectra<extension>` under `output.dir`. |
| `--out <path>`         | Write one selected format to a single path relative to the scan root. Requires exactly one effective output (pair with `--format <one>` under the two-output default).                                                                    |
| `--stdout`             | Print rendered output to stdout and skip all file writes. Multiple formats concatenate in effective order with no separator. Cannot be combined with `--out` or `--check`.                                                                |
| `--timestamp`          | Include `generatedAt` (ISO UTC) in the manifest. Omitted by default for deterministic output.                                                                                                                                             |
| `--check`              | Render in memory and compare exact bytes with the files on disk. Never writes. Exit `1` if any output is missing or stale.                                                                                                                |
| `--strict`             | Omit low-confidence heuristic findings (only `basis: "heuristic"` + `confidence: "low"` routes and env names; high-confidence findings and all other fields stay).                                                                        |
| `--max-files <n>`      | Override `limits.maxFiles` for this run. Must be a positive safe integer.                                                                                                                                                                 |
| `--max-file-bytes <n>` | Override `limits.maxFileBytes` for this run. Must be a positive safe integer.                                                                                                                                                             |

Missing/invalid option values are usage errors (exit `1`). Unknown formats are
config errors (exit `2`). Diagnostics and warnings go to stderr only; `--stdout`
writes rendered output to stdout.

### `init`

```bash
repospectra init [dir] [--force]
```

Creates `<dir>/repospectra.config.json` with the default config. The target
directory must already exist. An existing config is never overwritten without
`--force`. `init` never scans or executes anything.

### `validate`

```bash
repospectra validate <file>
```

Parses and validates a manifest file with the strict v1 schema, referential
integrity checks (duplicate component ids, dangling graph edges), and absolute
path checks. Valid input exits `0`; malformed/unreadable/invalid input prints
issues to stderr and exits `2`.

### Exit codes

- `0` — success (including valid `validate`, fresh `--check`, `--help`,
  `--version`).
- `1` — usage errors, fatal scan/render/file-limit errors, stale or missing
  `--check` outputs, or `init` refusing to overwrite.
- `2` — invalid config, unknown output format, or invalid/unreadable manifest in
  `validate`.

## Configuration

The default config file is `repospectra.config.json` in the scan root. The
schema is strict: unknown keys, unknown formats, unknown detector names, invalid
glob patterns, and output paths that escape the scan root are fatal (exit `2`).
A full configuration example (all sections are optional; `repospectra init`
writes a minimal version containing the default output, detectors, `ignore`,
and limits, and omitting `system` and `include`):

```json
{
	"system": {
		"id": "home-tracker",
		"name": "Home Tracker",
		"description": "Self-hosted household inventory app."
	},
	"output": {
		"dir": ".",
		"files": [
			{ "format": "json", "path": "repospectra.json" },
			{ "format": "markdown", "path": "repospectra.md" }
		]
	},
	"detectors": {
		"node": true,
		"java": true,
		"python": true,
		"go": true,
		"rust": true,
		"routes": true,
		"database": true,
		"config": true,
		"docs": true
	},
	"include": ["package.json", "pnpm-workspace.yaml", "apps/**", "packages/**"],
	"ignore": ["generated/**"],
	"limits": { "maxFiles": 20000, "maxFileBytes": 1048576 }
}
```

All config sections are optional and default as shown; `system` and `include`
are omitted by `init` defaults (`include` omitted means all paths). The example
above shows the optional predefined identity and collection-scope fields.

- `system`: optional predefined identity. User-supplied values win over derived
  values:
  - `id`: config `system.id` → normalized git remote (`github.com/owner/repo`) →
    root package name → scan directory name.
  - `name`: config `system.name` → root package name → scan directory name.
  - `description`: config `system.description` → first meaningful paragraph of
    the root README → `null`. Descriptions are redacted and capped at 280
    characters (with an ellipsis on truncation).
- `output`: `dir` (default `.`) and `files` (default JSON `repospectra.json` plus
  Markdown `repospectra.md`). Paths are relative to the scan root (config output
  paths are prefixed by `output.dir`); absolute paths and `..` escapes are
  rejected. `--out` is always scan-root relative and does not use `output.dir`.
- `detectors`: booleans, all default `true`. Ecosystem keys (`node`, `java`,
  `python`, `go`, `rust`) gate each detector; `routes`, `database`, and `config`
  gate shared sub-extractors (including env-name extraction); `docs` gates the
  universal docs/README enrichment. `config` is the detector flag name for env
  and Spring config extraction, not the config file itself.
- `include`: optional allowlist of repository-relative POSIX glob patterns.
  Omitted or empty means every path is eligible. When non-empty, only paths
  matching at least one pattern are collected.
- `ignore`: exclusion glob patterns. `ignore` wins over `include`. Patterns are
  evaluated in order; later matches win, and `!` re-includes a path. `include`
  has no negation semantics.
- Glob syntax: `*` matches within one segment, `**` across segments, `?` one
  character within a segment, and a trailing `/` means directory contents.
  Patterns containing `/` match the full relative path; patterns without `/`
  match any path segment at any depth. Absolute paths and `..` segments are
  invalid config. Use `./package.json` to target only the repo root.
- `limits`: `maxFiles` (default `20000`) and `maxFileBytes` (default `1048576`).
  Exceeding `maxFiles` after include/ignore filtering is fatal (exit `1`);
  files above `maxFileBytes` are skipped with a warning where a detector treats
  them as optional, or are fatal if an essential manifest requires them.
  CLI `--max-files` / `--max-file-bytes` override these for one run.

## Outputs

- **JSON** (`repospectra.json`): canonical, stable key order, 2-space indent,
  trailing newline. This is the canonical manifest contract; see
  [docs/manifest-schema.md](docs/manifest-schema.md).
- **Markdown** (`repospectra.md`): embedding-friendly summary with one title,
  a `## System` section, one `## Component: <name> (<id>)` section per
  component, and a `## Graph` section. It shows kind/ecosystem/language/runtime,
  entrypoints, frameworks, routes, database summary, env names, config keys,
  scripts names only (commands stay in JSON), top 10 runtime dependencies,
  all internal dependencies, a dev-dependency count, and capped docs paths. Full
  dependency lists stay in JSON.

## Guarantees

- **Determinism:** arrays are sorted and deduped by the builder, JSON keys use
  canonical order, Markdown headings/blocks are stable, `generatedAt` is
  omitted unless `--timestamp` is passed, and git metadata intentionally omits
  `dirty`. Repeat scans of unchanged inputs produce byte-identical output.
  Warnings never enter the manifest; they go to stderr only.
- **Redaction:** free-text fields derived from scanned files (README summaries,
  config descriptions, script values, specifiers, base paths) pass through a
  bounded deterministic redactor. PEM private-key blocks, sensitive assignments
  (secret/token/password/key/credential/auth/DSN-like names), URL credentials,
  AWS/GitHub/Slack/JWT token shapes become `[REDACTED]`; email addresses become
  `<email>`; home directory prefixes become `~`. Input is capped at 100,000
  characters before redaction.
- **Deny list:** reads of deny-listed files are refused at the `FileIndex` layer
  with `DeniedFileError`, so a detector bug cannot read secret values. Matching
  is basename-based and case-insensitive for `.env` and `.env.*` (except the
  readable key-name sources `.env.schema` and `.env.example`), `.npmrc`,
  `.pypirc`, extensions `.pem`, `.key`, `.p12`, `.jks`, `.keystore`, and
  basenames starting with `id_rsa`, `credentials`, or `secrets`.
- **Keys and names only:** `.env.schema` / `.env.example` are parsed for key
  names only, and `.properties` / YAML config files are parsed for keys/profiles
  only (the Spring context path is surfaced as a redacted `basePath`); values are
  never emitted.
- **No execution, no network:** scanned repositories are never executed (no
  npm/pnpm/maven/gradle/python/go/cargo scripts or build tools). The only
  subprocesses are read-only local `git` commands via `execFile` with
  `LC_ALL=C` and no shell; no network commands are run.
- **Safe paths:** emitted paths are relative POSIX paths; absolute paths, home
  directories, and emails are rejected/redacted. Symlinks are never followed,
  binary files (NUL bytes) are skipped, and fallback walking skips common build
  and dependency directories.

## v1 non-goals

- Not a code index, full source archive, security scanner, or license auditor.
- No execution of scanned repositories and no network access.
- No storage, vectorization, embedding, LLM integration, MCP server, or push
  behavior.
- No runtime third-party plugins; detectors and renderers are in-repo
  registries only.
- Renderers are JSON and Markdown only (`chunks` NDJSON is future work).
- No content hash (`manifestId`) in v1.

## Limitations

- Detection is static and intentionally heuristic: source scanning uses
  regex/text patterns rather than compilers or full ASTs. Treat routes, tables,
  entrypoints, and inferred frameworks as best-effort evidence with provenance.
- Resolved versions are parsed only from pnpm lockfile importers (`pnpm-lock.yaml`
  v6/v9, including multi-document YAML); npm/yarn/bun lockfiles,
  `poetry.lock`, `uv.lock`, `go.sum`, and `Cargo.lock` remain declared-only
  (`resolved: null`).
- Helm support is static and chart-scoped: chart `values.yaml` keys are
  flattened (values discarded), template `env:` blocks yield declared env names,
  and charts add the `helm` framework/build-system signal. Helm templating is
  never rendered; chart dependencies, ConfigMap/Secret data keys, and values
  outside `values.yaml` are not resolved.
- Express router mount prefixes and FastAPI `include_router` prefixes are
  composed for common static patterns across files; Hono routing, dynamic
  prefixes, and some framework-specific conventions remain heuristic.
- Java support parses Maven XML and Gradle Kotlin/Groovy DSL as text with local
  parent/BOM resolution only; non-default Maven profiles and external BOM
  resolution are not evaluated, Gradle facts are `heuristic`, and Liquibase is
  deferred.
- Large lockfiles or files above `limits.maxFileBytes` are skipped with a warning
  (for example a lockfile that exceeds the default 1,048,576-byte cap), which can
  leave versions unresolved; raise `--max-file-bytes` for that run if needed.
- Redaction and the deny list are deterministic best-effort guards, not a
  guarantee against every novel secret format. Denied files are the primary
  protection; do not add secret-bearing files to a scan that you cannot share.
- Route, env, table, and docs caps/limits are fixed per component (for example
  200 routes per component in non-Node detectors and 100 docs files per
  component); the Markdown renderer truncates long dependency and docs lists.
- See [docs/detectors.md](docs/detectors.md) for per-ecosystem details and known
  limitations.

## Contributing and testing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, PR expectations,
and fixture/security rules. Please follow the
[Code of Conduct](CODE_OF_CONDUCT.md) and report security issues privately per
the [Security policy](SECURITY.md).

```bash
pnpm install
pnpm format      # biome check --write .
pnpm lint        # biome check .
pnpm typecheck   # tsc --noEmit
pnpm test        # node --test
pnpm build       # tsdown -> dist/cli.js
node dist/cli.js scan . --stdout
```

Working rules: never execute scanned repositories, do not use the network in
code or tests, never read `.env`, credentials, secrets, or key files (including
fixture sentinel files), emit relative POSIX paths only, keep diagnostics on
stderr, and keep detectors, renderers, and schema assembly separated. Tests use
fixtures under `tests/fixtures/` and temp directories under `/tmp/opencode`; see
[docs/testing.md](docs/testing.md) for test layout, golden update procedure, and
smoke-scan guidance.

## Documentation

- [Implementation plan](docs/plan.md)
- [Architecture](docs/architecture.md)
- [Manifest schema](docs/manifest-schema.md)
- [Detectors](docs/detectors.md)
- [Testing](docs/testing.md)
- [Decisions (ADRs)](docs/decisions/)
- [Contributing](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security policy](SECURITY.md)
- [Changelog](CHANGELOG.md)

## License

MIT — see [LICENSE](LICENSE).
