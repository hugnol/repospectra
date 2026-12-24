# repospectra — Implementation Plan

**Status:** Approved (2026-12-17)
**Repo:** `~/Projects/repospectra`
**Canonical copy:** this file becomes `docs/plan.md` in the repo during Phase 0.

---

## 1. Purpose

`repospectra` is a standalone CLI that scans any repository and emits a deterministic
manifest describing the system: identity, components, dependencies, workspace graph,
frameworks, entrypoints, scripts, environment variable names, routes, configuration
keys, database tables, and docs.

The manifest is the product. Downstream consumers (git storage, vector databases,
LLM Q&A, MCP servers) read the file; `repospectra` does not push, embed, or query.

### Non-goals

- Not a code index or full source archive.
- Not a security scanner or license auditor.
- No code execution (no npm/maven/gradle/python scripts).
- No network access.
- No storage, vectorization, or LLM integration in v1.

---

## 2. Decisions

| Decision | Choice |
|---|---|
| Name | `repospectra` |
| Form factor | Standalone repo + CLI, not tied to any existing project |
| Runtime | Node `>=20`; dev requires `>=22.6` for native TS type stripping |
| Package manager | pnpm |
| Config file | `repospectra.config.json` (avoids collision with output) |
| Output | `repospectra.json` (canonical) + `repospectra.md` (embedding-friendly) |
| Schema validation | `zod` for config + manifest; JSON Schema generation deferred |
| Runtime deps | `zod`, `yaml`, `smol-toml`, `fast-xml-parser` |
| Git metadata | `remote`, `head`, `branch`; **no `dirty`**; no timestamp unless `--timestamp` |
| Scanning | `git ls-files -co --exclude-standard` first; deny-listed walker fallback |
| Provenance | Every derived fact carries `basis` (`declared` / `resolved` / `heuristic` / `config`) + `source`; heuristics also carry `confidence` |
| Warnings | stderr only, never inside the manifest |
| Ecosystems | Node/pnpm/turbo, Java/Spring Boot (Maven + Gradle, Java + Kotlin), Python, Go, Rust |
| Java scope | Maven + Gradle, Kotlin included, Spring config keys included, Liquibase deferred |
| Plugins | In-repo registries only; runtime third-party plugins out of scope |
| Formats | Renderer registry; JSON + Markdown in v1; `chunks` NDJSON later |

---

## 3. Architecture

```text
repo
  -> file index (git ls-files + fallback walker)
  -> universal detectors (git, docs)
  -> ecosystem detectors (node, java, python, go, rust)
       -> sub-extractors (routes, config, database, env)
  -> ManifestBuilder (dedupe, sort, aggregate)
  -> Renderer registry (json, markdown, ...)
  -> repospectra.json / repospectra.md
```

### Boundaries

- `src/manifest/` owns the schema and assembly. Nothing else writes manifest shapes.
- `src/detect/` owns filesystem/git access. Detectors never render.
- `src/render/` owns output formatting. Renderers never scan.
- `src/config.ts` owns config parsing and validation; fail fast.
- Shared interfaces (`schema.ts`, `detect/registry.ts`, `render/index.ts`) are
  orchestrator-owned during the phased build; phase agents request changes.

### Component identity

- `component.id` = POSIX relative path from repo root (`"."` for root).
- Graph edges reference `id`, not display names.
- The root is always a component: `kind: "workspace-root"`.

### System identity

Config can supply predefined system metadata when the repository does not carry
its own identity (for example an unnamed directory or a system whose product name
is not in the repo). User-supplied values always win over derived values.

`system.id` precedence:
1. explicit `config.system.id`
2. normalized git remote (`github.com/owner/repo`)
3. root package name
4. directory name

`system.name` precedence:
1. explicit `config.system.name`
2. root package name
3. directory name

`system.description` precedence:
1. explicit `config.system.description` (redacted and capped like derived text)
2. first meaningful paragraph of the root README (redacted and capped)
3. `null`

### Collection scope

Config also controls what the scanner collects:

- `detectors` booleans gate each ecosystem (`node`, `java`, `python`, `go`,
  `rust`) and shared extractors (`routes`, `database`, `config`, `docs`).
- Optional `include` globs form an allowlist: when present and non-empty, only
  repository-relative POSIX paths matching at least one pattern are collected.
- `ignore` globs exclude paths; `ignore` wins over `include`. Omitted or empty
  `include` means all paths are eligible.
- Glob patterns are repository-relative; absolute paths and `..` escapes are
  invalid config and fail fast.

---

## 4. Repo layout

```text
repospectra/
  package.json
  tsconfig.json
  biome.json
  tsdown.config.ts
  AGENTS.md
  README.md
  LICENSE
  docs/
    plan.md
    architecture.md
    manifest-schema.md
    detectors.md
    testing.md
    decisions/
      0001-standalone-cli.md
      0002-config-filename.md
      0003-basis-and-confidence.md
      0004-java-spring-support.md
    handoffs/
  src/
    cli.ts
    config.ts
    manifest/
      schema.ts
      builder.ts
      validate.ts
    detect/
      git.ts
      files.ts
      docs.ts
      registry.ts
      ecosystems/
        node/
        java/
        python/
        go/
        rust/
    render/
      index.ts
      json.ts
      markdown.ts
    util/
      paths.ts
      redact.ts
      text.ts
  tests/
    fixtures/
    *.test.ts
```

---

## 5. Manifest schema (v1)

```jsonc
{
  "schemaVersion": 1,
  "generator": { "name": "repospectra", "version": "0.1.0" },
  "repository": {
    "name": "example-repo",
    "root": ".",
    "vcs": {
      "type": "git",
      "remote": "github.com/owner/example-repo",
      "head": "abc123",
      "branch": "main"
    }
  },
  "system": {
    "id": "example-id",
    "name": "Example ID",
    "description": "First README paragraph, capped.",
    "languages": [{ "name": "typescript", "files": 120 }],
    "packageManagers": ["pnpm@12.28.0"],
    "buildSystems": ["turbo"],
    "frameworks": [
      { "name": "hono", "version": "^5.0.0", "basis": "declared" }
    ],
    "databases": [
      { "engine": "sqlite", "orm": "drizzle" }
    ]
  },
  "components": [
    {
      "id": "apps/server",
      "name": "server",
      "path": "apps/server",
      "kind": "application",
      "ecosystem": "node",
      "language": "typescript",
      "entrypoints": ["src/index.ts"],
      "scripts": { "dev": "tsx watch src/index.ts", "build": "tsdown" },
      "dependencies": {
        "runtime": [
          {
            "name": "hono",
            "specifier": "^5.0.0",
            "resolved": "5.0.0",
            "scope": "runtime",
            "managed": false,
            "basis": "resolved"
          }
        ],
        "dev": [],
        "internal": [
          { "name": "@example/db", "specifier": "workspace:*", "basis": "declared" }
        ]
      },
      "frameworks": [
        { "name": "hono", "version": "^5.0.0", "basis": "declared" }
      ],
      "env": [
        {
          "name": "DATABASE_URL",
          "source": "apps/server/.env.schema",
          "sensitive": true,
          "basis": "declared"
        }
      ],
      "config": {
        "keys": ["spring.datasource.url"],
        "profiles": ["dev", "prod"],
        "basePath": "/api"
      },
      "routes": [
        {
          "method": "GET",
          "path": "/api/health",
          "source": "src/app.ts:12",
          "framework": "hono",
          "confidence": "medium",
          "basis": "heuristic"
        }
      ],
      "database": {
        "engine": "sqlite",
        "orm": "drizzle",
        "migrations": "drizzle",
        "tables": [
          {
            "name": "user",
            "source": "packages/db/src/schema/auth.ts",
            "basis": "heuristic"
          }
        ]
      },
      "docs": { "readme": "README.md", "files": ["README.md"] }
    }
  ],
  "graph": {
    "edges": [
      { "from": "apps/server", "to": "packages/db", "type": "workspace" }
    ]
  }
}
```

### Field rules

- Arrays are sorted: components by `id`, dependencies by `name`, routes by `path` then
  `method`, tables by `name`.
- No absolute paths, no home directories, no emails.
- No config/env values; keys and names only.
- `resolved: null` is valid and means “not resolved without executing tooling”.
- `managed: true` for BOM/parent-managed versions (Maven, Gradle platforms).
- `basis` is mandatory on derived items; `confidence` is mandatory on heuristic items.
- `kind`: `application` | `service` | `library` | `tool` | `workspace-root` | `unknown`.
- `schemaVersion` is an integer; breaking changes bump it.

### Validation

- `zod` schemas in `src/manifest/schema.ts` validate config and manifest.
- `src/manifest/validate.ts` also checks referential integrity (edges point to components).
- `repospectra validate <file>` exits `2` on invalid input.

---

## 6. Detector contracts

```ts
interface DetectorContext {
  root: string;
  files: FileIndex;              // tracked + untracked, relative POSIX paths
  git: GitClient;                // injectable for tests
  read(path: string): Promise<string>;
  readJson<T>(path: string): Promise<T>;
  warn(message: string): void;
  redact(value: string): string;
  limits: { maxFiles: number; maxFileBytes: number };
}

interface EcosystemDetector {
  id: "node" | "java" | "python" | "go" | "rust";
  markers: string[];
  detect(ctx: DetectorContext): Promise<DetectionResult>;
}

interface DetectionResult {
  components: Component[];
  edges: GraphEdge[];
}

interface Renderer {
  format: string;
  extension: string;
  render(manifest: Manifest): string;
}
```

- Detectors are pure with respect to input; no writes.
- Malformed essential files (`package.json`, `pom.xml`, `pyproject.toml`, `go.mod`,
  `Cargo.toml`) are fatal; unreadable optional files are warnings.
- Tests inject a fake `GitClient` and a fixed clock.

---

## 7. Ecosystem support matrix

| Ecosystem | Detection | Dependencies | Routes | Config / env | Database |
|---|---|---|---|---|---|
| **Node** | `package.json`, pnpm/npm/yarn workspaces, turbo/nx/lerna, `packageManager` | declared + catalog; resolved from `pnpm-lock.yaml` (Phase 3) | Hono/Express regex; TanStack Router and Next file routes | `.env.schema`/`.env.example` names; `process.env`, `import.meta.env`, `Bun.env` | Drizzle/Prisma + SQL `CREATE TABLE` |
| **Java / Spring** | Maven `pom.xml`, Gradle `build.gradle[.kts]`, `settings.gradle[.kts]`, `libs.versions.toml` | Maven coordinates + scope + managed; Gradle configurations + catalog; internal module edges | `@RestController`/`@Controller`, class + method mappings, `@RequestMapping` variants | `application*.properties/yml` keys, profiles, `@Value`, `@ConfigurationProperties`, `System.getenv` | JPA `@Entity`/`@Table`, Flyway SQL; Liquibase deferred |
| **Python** | `pyproject.toml` (PEP 621, Poetry, uv workspace), `requirements*.txt` | declared; resolved from `poetry.lock`/`uv.lock` (later) | FastAPI/Flask decorators | `os.environ`, `os.getenv`, `.env.example` | SQLAlchemy `__tablename__`, Alembic SQL |
| **Go** | `go.mod`, `go.work` | module requires + replaces (exact versions) | `gin`, `echo`, `chi`, `net/http` patterns | `os.Getenv` | SQL migrations |
| **Rust** | `Cargo.toml`, workspace members, `workspace = true` deps | declared + workspace deps; resolved from `Cargo.lock` (later) | axum/actix/Rocket patterns | `std::env::var` | sqlx/diesel migrations |

### Java/Spring specifics

- `java` detector owns build tool, modules, dependencies, language, runtime.
- `spring` sub-detector owns entrypoints, routes, config, JPA/Flyway.
- Route confidence: `high` when class + method mappings are static literals;
  `low` when constants/dynamic expressions are used.
- `server.servlet.context-path` goes to `config.basePath`, not rewritten into routes.
- Engine inferred from driver dependency (`postgresql`, `mysql-connector-j`, `h2`,
  `mssql-jdbc`), never from the JDBC URL.
- Never emit `spring.datasource.url` values or any config values.
- Maven profiles: default profile only in v1; non-default profiles are a warning.
- Gradle is parsed as text (regex) and marked `basis: "heuristic"`; never executed.

---

## 8. Renderers

- **JSON** — canonical, stable key order, 2-space indent, trailing newline.
- **Markdown** — embedding-friendly:
  - one `#` title and system summary;
  - one `##` section per component with kind, frameworks, entrypoints, route count,
    table count, and **top dependencies only**;
  - full dependency lists stay in JSON;
  - stable headings and anchors.
- **Chunks** — NDJSON for streaming/RAG: a leading `system` record (repository
  facts + `graph.edges`) plus one flattened, self-contained `component` record per
  line; each record repeats `type` and `schemaVersion`, and key order matches the
  JSON renderer.

---

## 9. CLI

```text
repospectra scan [dir] [--config <file>] [--format json,markdown]
                        [--out <path>] [--stdout] [--timestamp] [--strict]
                        [--check] [--max-files N] [--max-file-bytes N]
repospectra init [dir] [--force]
repospectra validate <file>
repospectra --version
repospectra --help
```

- Default: scan `.`, load `repospectra.config.json` if present, write JSON + Markdown.
- `--strict` omits low-confidence heuristic findings.
- `--check` renders in memory and exits `1` if files on disk differ.
- Exit codes: `0` success, `1` fatal scan/render error or stale `--check`, `2` invalid config/manifest.
- `init` never overwrites without `--force`.
- Diagnostics go to stderr; `--stdout` suppresses file writes.

### Config

```json
{
  "system": {
    "id": "example-id",
    "name": "Example ID",
    "description": "Example system description."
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
    "airflow": true,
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

Unknown keys, unknown formats, and unknown detector names are fatal. Output paths must
resolve inside the repo root. `include` is optional; when non-empty it restricts
collection to matching repo-relative POSIX paths, with `ignore` taking precedence.
`system.id`, `system.name`, and `system.description` are optional predefined values
that override repo-derived identity; see "System identity" and "Collection scope".

---

## 10. Safety rules

- Never read `.env`, `.env.*`, `.npmrc`, `.pypirc`, `*.pem`, `*.key`, `*.p12`,
  `*.jks`, `*.keystore`, `id_rsa*`, `credentials*`, `secrets*`.
- `.env.schema` / `.env.example`: parse **keys only**; never read right-hand values.
- `application*.yml` / `.properties`: parse **keys only**; never emit values.
- Redact secret-shaped strings from any emitted text (README, scripts, config keys).
- No shell; use `execFile("git", args)` with `LC_ALL=C`.
- Do not follow symlinks outside the repo root.
- Skip binaries (NUL bytes) and files above the size cap.
- Emit relative POSIX paths only; strip absolute home paths.
- Submodules and nested repos are not scanned.

---

## 11. Testing

- Runner: `node --test` (native TS type stripping).
- Fixtures:
  - `node-single`
  - `node-pnpm-monorepo` (catalog + workspace edges)
  - `java-maven-multimodule` (parent BOM, `dependencyManagement`)
  - `java-gradle-spring` (Kotlin DSL + `libs.versions.toml`, controllers, entities, `application.yml`)
  - `python-uv`
  - `go-mod`
  - `rust-workspace`
- Required tests:
  - schema/config validation failures
  - byte-identical determinism (scan twice)
  - no env/config values leak into output
  - redaction and deny-list behavior
  - route/db extraction snapshots per ecosystem
  - renderer snapshots (JSON + Markdown)
  - `init` no-overwrite, `--check` stale/fresh, `--stdout`
  - golden manifest for one fixture
- No network in tests.

---

## 12. Phases

### Phase 0 — Bootstrap

- [x] Create `~/Projects/repospectra` and `git init`.
- [x] `package.json` (`name: repospectra`, `bin`, `type: module`, engines `>=20`).
- [x] `tsconfig.json`, `biome.json`, `tsdown.config.ts`, `.gitignore`, `LICENSE`.
- [x] Create `AGENTS.md` (Section 14), `docs/` tree (Section 15).
- [x] Copy this plan to `docs/plan.md`.
- [x] CLI stub with `--help` / `--version`.
- [x] `pnpm install`, `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm build` pass.

### Phase 1 — Core model, CLI, config, Node + git

- [x] `src/manifest/schema.ts` (zod) + `builder.ts`.
- [x] `src/config.ts` with fail-fast validation.
- [x] `src/detect/files.ts` (`git ls-files -co --exclude-standard`, fallback walker).
- [x] `src/detect/git.ts` (`remote`, `head`, `branch`; no `dirty`).
- [x] `src/detect/ecosystems/node/` — workspace discovery, root component, deps,
      catalog resolution, scripts, entrypoints, `system.id`.
- [x] `src/render/index.ts` + `json.ts`.
- [x] Tests: single package, pnpm monorepo, determinism, config errors.
- [x] Acceptance: `repospectra scan tests/fixtures/node-pnpm-monorepo` emits sorted JSON
      with a root component and workspace edges.

### Phase 2 — Markdown, CLI UX, validation

- [x] `src/render/markdown.ts` (concise per component, top deps only).
- [x] `init`, `validate`, `--format`, `--out`, `--stdout`, `--timestamp`, `--check`.
- [x] stderr diagnostics + exit codes.
- [x] Tests: renderer snapshots, invalid manifest, no-overwrite, `--check`.
- [x] Acceptance: JSON + Markdown emitted; `--check` fails when stale; `validate` exits `2`
      on invalid input.

### Phase 3 — Fidelity and deep detectors

- [x] `basis`/`confidence` on all derived items; `--strict`.
- [x] Resolved versions from `pnpm-lock.yaml` (declared + resolved).
- [x] Env detector (names only) with sensitive flag.
- [x] Route extractors: Hono/Express, TanStack Router, Next.
- [x] Database extractors: Drizzle, Prisma, SQL migrations.
- [x] Docs detector (README summary capped, docs list).
- [x] Fingerprints (framework/tooling/database tags).
- [x] Redaction, deny list, limits; secret-leak test.
- [x] Acceptance: a monorepo fixture shows routes/tables/env names with
      provenance; no values leak.

### Phase 3b — Config-fed system metadata and collection scope

- [x] Add optional `system.description` config override (redacted, capped) and
      document `system.id`/`system.name` precedence; allow unnamed/generic repos
      to carry predefined identity.
- [x] Add optional `include` glob allowlist applied at file-index time; `ignore`
      wins; reject absolute paths and `..` escapes in glob config.
- [x] Wire `--config` and generated default config; update `repospectra init`
      only if new defaults are needed.
- [x] Tests: predefined name/id/description for a repo with no package identity,
      include-only collection, ignore-over-include precedence, invalid globs fail.
- [x] Acceptance: a scoped config scan emits a valid deterministic manifest with
      only selected files and config-supplied identity.

### Phase 4a — Java / Spring Boot

- [x] `fast-xml-parser` Maven parser: parent, properties, modules, scopes,
      `dependencyManagement`.
- [x] Gradle parser: `settings.gradle[.kts]` includes, `build.gradle[.kts]`
      configurations, `libs.versions.toml`.
- [x] Module graph edges (Maven modules, Gradle `project(":x")`).
- [x] Spring sub-detector: `@SpringBootApplication`, controller routes,
      config keys/profiles, JPA entities, Flyway SQL.
- [x] Java/Kotlin language and runtime version detection.
- [x] Fixtures: Maven multi-module, Gradle Kotlin DSL Spring app.
- [x] Acceptance: fixtures produce expected components, managed dependencies,
      high-confidence routes, config keys, and tables; no values leak.

### Phase 4b — Python, Go, Rust

- [x] Python detector + fixture.
- [x] Go detector + fixture.
- [x] Rust detector + fixture.
- [x] Register detectors; orchestrator updates `detect/registry.ts`.
- [x] Acceptance: each fixture yields components, dependencies, and available
      routes/config/db facts with provenance.

### Phase 5 — Docs, golden test, real-world smoke

- [x] `README.md`, `docs/architecture.md`, `docs/manifest-schema.md`,
      `docs/detectors.md`, `docs/testing.md`, ADRs.
- [x] Golden manifest fixture test.
- [x] Scan a local real-world Node repository; review output for correctness and noise.
- [x] Final: `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm build`, scan smoke.

### Phase 6 — Local multi-ecosystem smoke hardening

- [x] Local smoke projects: Spring Boot + Helm, Node/Express + Drizzle,
      Python/FastAPI + Alembic, Go/Gin + migrate, Rust/Axum + SQLx (created
      under `/tmp/opencode/repospectra-smoke/`, not committed).
- [x] Universal Helm chart enrichment: `Chart.yaml` detection, `values.yaml`
      config keys, template `env:` declared names, `helm` framework/build
      system hint (gated by `detectors.config`).
- [x] Compose Express cross-file `app.use(prefix, router)` mount prefixes.
- [x] Compose FastAPI cross-module `include_router(..., prefix=...)` prefixes.
- [x] Extract uppercase `${ENV_NAME}` placeholders from Spring config files as
      heuristic env names without values.
- [x] Parse multi-document pnpm lockfiles; raise default `maxFileBytes` to
      1 MiB so typical lockfiles resolve in real repositories.
- [x] Tests for Helm, Express mounts, FastAPI prefixes, Spring placeholders,
      multi-document lockfiles; re-scan smoke projects and validate manifests.
- [x] Acceptance: all smoke manifests validate, remain deterministic, contain
      Helm deploy facts/env/config names, and show correct mounted route paths
      with no secret/value leaks.

### Phase 9 — Airflow DAG and asset support

- [x] Additive `components[].airflow` schema with deterministic builder merge,
      source-path validation, and JSON/Markdown rendering; schema version stays 1.
- [x] Static classic/TaskFlow DAG, schedule, task/group, dependency, asset,
      plugin, and connection extraction under Python ownership/exclusions/limits.
- [x] `detectors.airflow` default true, requiring `python` and included by
      `--stack python`; no separate Airflow stack or changes to shared flags.
- [x] `apache-airflow`/provider framework fingerprints and relevant `dags/` /
      `src/dags/` entrypoints; assets stay out of workspace graph edges.
- [x] Fixture, focused tests, duplicate-component merge tests, detector/stack
      tests, determinism, secret-safe URI tests, and Airflow JSON/Markdown goldens.
- [x] Documentation, ADR `0005-airflow-support.md`, verification, and handoff.
- [x] Acceptance: existing and new suites, lint, typecheck, build, and packed
      smoke pass; no network, scanned-code execution, commit, or upstream clone.

Upstream `apache/airflow` monorepo hardening is intentionally a separate later
phase. This phase targets typical Airflow DAG/application repositories and skips
runtime/dynamic constructs it cannot establish from same-file static evidence.

---

## 13. Subagent workflow and handoff protocol

### Orchestration

- The orchestrator (main agent) owns the plan, shared interfaces, and phase boundaries.
- One subagent per phase. Phase 4b may run three subagents in parallel
  (Python, Go, Rust) with disjoint ecosystem folders.
- Shared files (`src/manifest/schema.ts`, `src/detect/registry.ts`, `src/render/index.ts`,
  `docs/plan.md`) are orchestrator-owned. Phase agents propose changes; the orchestrator
  applies them.

### Subagent prompt template

```text
You are implementing Phase <N> of repospectra.

Read first:
- AGENTS.md
- docs/plan.md
- docs/handoffs/<previous>.md
- docs/architecture.md
- docs/manifest-schema.md

Scope:
- <files/directories you may create or edit>

Do not edit:
- <shared files reserved for the orchestrator>

Acceptance criteria:
- <phase criteria>

Verification:
pnpm test
pnpm typecheck
pnpm lint
pnpm build

Before finishing:
1. Update the progress log and checkboxes in docs/plan.md.
2. Write docs/handoffs/phase-<N>.md using the template below.
3. If a shared interface must change, stop and add a "Proposed interface change"
   section to the handoff instead of editing the shared file.
```

### Handoff template

```md
# Phase <N> handoff

Status: complete | blocked
Summary: <what was built and why>
Files added/changed: <list>
Public interfaces: <types, functions, registries>
Decisions: <new decisions + ADR links>
Verification: <commands run and results>
Known limitations: <what is heuristic, deferred, or risky>
Next phase needs: <context the next agent must read or act on>
Proposed interface change: <only if blocked>
```

### Rules

- The next agent reads `AGENTS.md`, `docs/plan.md`, and the latest handoff before starting.
- The plan is the source of truth; handoffs add detail and decisions.
- A phase is not done until the plan is updated and the handoff exists.
- Do not edit another phase's files.
- Do not commit or push unless the user asks.

---

## 14. AGENTS.md (draft to create in Phase 0)

```md
# AGENTS.md

## Project

repospectra is a standalone CLI that scans a repository and emits a deterministic
manifest (`repospectra.json` + `repospectra.md`) for downstream indexing and Q&A.

## Read first

1. `docs/plan.md` — approved plan and progress log
2. `docs/handoffs/` — latest completed phase
3. `docs/architecture.md` — boundaries, registries, data flow
4. `docs/manifest-schema.md` — output contract
5. `docs/decisions/` — architecture decisions

## Working rules

- Work only within the assigned phase; do not edit other phases' files.
- Never execute scanned repositories (no npm/maven/gradle/python scripts).
- No network access.
- Never read `.env` values; config and env output is names/keys only.
- Fail fast on invalid config or malformed essential files.
- Emit relative POSIX paths only.
- Keep detectors, renderers, and schema assembly separated.
- Before finishing: update `docs/plan.md` and write `docs/handoffs/phase-<N>.md`.
- If a shared interface must change, document it in the handoff and stop.

## Commands

pnpm install
pnpm test
pnpm typecheck
pnpm lint
pnpm build
node dist/cli.js scan .
```

---

## 15. docs/ structure

```text
docs/
  plan.md                  # this plan + progress log
  architecture.md          # boundaries, registries, data flow
  manifest-schema.md       # field reference, examples, compatibility
  detectors.md             # detector contract + per-ecosystem notes/limitations
  testing.md               # fixtures, commands, golden tests
  decisions/               # ADRs
  handoffs/                # one file per phase
```

---

## 16. Verification

```bash
pnpm install
pnpm test
pnpm typecheck
pnpm lint
pnpm build
node dist/cli.js scan .
node dist/cli.js validate repospectra.json
```

Real-world smoke:

```bash
cd /path/to/example-repo
node ~/Projects/repospectra/dist/cli.js scan .
```

---

## 17. Progress log

| Phase | Status | Agent | Handoff |
|---|---|---|---|
| 0 Bootstrap | complete | bootstrap | `docs/handoffs/phase-0.md` |
| 1 Core | complete (2026-12-17) | core | `docs/handoffs/phase-1.md` |
| 2 Render/CLI | complete (2026-12-17) | render | `docs/handoffs/phase-2.md` |
| 3 Fidelity | complete (2026-12-18) | fidelity | `docs/handoffs/phase-3.md` |
| 3b Config inputs | complete (2026-12-18) | config | `docs/handoffs/phase-3b.md` |
| 4a Java/Spring | complete (2026-12-18) | java | `docs/handoffs/phase-4a.md` |
| 4b Python/Go/Rust | complete (2026-12-18) | polyglot | `docs/handoffs/phase-4b.md` |
| 5 Docs & smoke | complete (2026-12-18) | docs | `docs/handoffs/phase-5.md` |
| 6 Smoke hardening | complete (2026-12-18) | smoke | `docs/handoffs/phase-6.md` |
| 7 Hardening corpus | complete (2026-12-20) | hardening | `docs/handoffs/phase-7.md` |
| 8 Release & integrations | complete (2026-12-20) | release | `docs/handoffs/phase-8.md` |
| 9 Airflow support | complete (2026-12-22) | airflow | `docs/handoffs/phase-9.md` |
| 10 Manifest audit | complete (2026-12-23) | audit | `docs/handoffs/phase-10.md` |
| 11 Chunks renderer | complete (2026-12-24) | chunks | `docs/handoffs/phase-11.md` |

Phase 9 dry-run note (2026-12-22): the implementation was additionally
smoke-tested read-only against pinned public Airflow repositories under
`/tmp/opencode` (not vendored); results and follow-ups are in
`docs/handoffs/phase-9.md`.

---

## 18. Future work (not v1)

- Resolved versions from `poetry.lock`, `uv.lock`, `Cargo.lock`, Maven BOM resolution.
- Liquibase changelogs.
- Docker/Compose/CI/IaC harvesting beyond Helm chart values/env names.
- External detector plugins.
- `manifestId` content hash.
- MCP server / storage adapters (separate project).
