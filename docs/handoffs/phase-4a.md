# Phase 4a handoff

Status: complete (2026-12-18)

Summary: Implemented the Java/Kotlin ecosystem detector with Maven and Gradle
build parsers, multi-module workspace graph discovery, a Spring Boot
sub-detector (entrypoints, routes, config keys/profiles/basePath, heuristic
environment names, JPA entities and Flyway migrations), curated framework and
database fingerprints, and runtime version detection. Added Maven and Gradle
Kotlin DSL Spring fixtures and tests covering happy paths, malformed inputs,
redaction/deny-list safety, strict mode, and detector flag gating.

Schema addition (shared file, optional/additive):

- `src/manifest/schema.ts`: added `RuntimeSchema`, exported `RuntimeInfo`,
  optional `Component.runtime?: RuntimeInfo`, and optional
  `SystemInfo.runtimes?: RuntimeInfo[]`. Both fields are omitted when empty so
  existing Node manifests and golden outputs are unchanged.
- `src/manifest/builder.ts`: aggregates component runtimes into
  `system.runtimes` (sorted deterministically, only emitted when non-empty).
- `src/render/json.ts` / `src/render/markdown.ts`: canonical key ordering for
  `runtime`/`runtimes` and Markdown runtime rendering.

Files added:

- `src/detect/ecosystems/java/common.ts` — shared `JavaBuildFacts`,
  path/ownership helpers, test/deny-list helpers, optional text reading with
  warnings, deterministic dependency sorting.
- `src/detect/ecosystems/java/source.ts` — deterministic Java/Kotlin source
  scanner: comment/string masking preserving line numbers, annotation parser
  with balanced arguments, class/body discovery, same-file string constants.
- `src/detect/ecosystems/java/maven.ts` — `fast-xml-parser` Maven model:
  validation, parent inheritance and cycle detection, property interpolation,
  default profiles (non-default profiles warned and ignored), modules,
  `dependencyManagement`/imported BOMs, managed versions, scopes, internal
  module dependency moves, compiler/Java/Kotlin/Spring Boot facts.
- `src/detect/ecosystems/java/gradle.ts` — text/regex Gradle parser:
  `settings.gradle[.kts]` includes/rootProject.name/custom projectDir,
  `build.gradle[.kts]` plugins, dependencies, platform/BOM declarations,
  project dependencies, configurations, Java toolchain/compatibility facts,
  and `gradle/libs.versions.toml` via `smol-toml`. Malformed TOML warns and
  continues.
- `src/detect/ecosystems/java/frameworks.ts` — Java/Kotlin runtime detection,
  curated framework fingerprints (`spring-boot`, `spring-web`,
  `spring-webflux`, `spring-data-jpa`, `spring-security`, `flyway`),
  dependency-based database engine inference, JPA signal detection.
- `src/detect/ecosystems/java/routes.ts` — Spring controller route extraction
  with class/method mappings, mapping arrays and method arrays, same-file
  constants (low confidence), dynamic fallback `:dynamic` (low confidence),
  static literal routes high confidence, deterministic sorting/dedupe.
- `src/detect/ecosystems/java/spring.ts` — `scanSpringSource` orchestration for
  entrypoints, routes, `@Value`/`@ConfigurationProperties`/`System.getenv`
  environment heuristics, and JPA entity table extraction.
- `src/detect/ecosystems/java/config.ts` — properties/YAML config parsing,
  profiles from `application-*`/`bootstrap-*` filenames, dotted key
  flattening without values, `server.servlet.context-path` → redacted
  `basePath`, malformed YAML warnings and skips.
- `src/detect/ecosystems/java/database.ts` — Flyway migration detection,
  SQL comment stripping, `CREATE TABLE` extraction, database info assembly.
- `src/detect/ecosystems/java/index.ts` — `detectJava`/`javaDetector`
  orchestrator; merges Maven/Gradle facts, synthesizes root when needed,
  scans sources/config/migrations with ownership, builds components/edges/
  runtime/framework/database/system hints, gates sub-extractors by detector
  flags, enforces route cap warnings.
- `tests/java.test.ts` — malformed POM/YAML/TOML handling, Maven property and
  default-profile behavior, Groovy Gradle parsing, route/config/entity/Flyway
  extraction, empty-repo behavior.
- `tests/java-fidelity.test.ts` — Maven multi-module and Gradle Kotlin DSL
  fixture acceptance including no sentinel leaks, deterministic output,
  `--strict` filtering, and detector flag gating.
- `tests/fixtures/java-maven-multimodule/` — parent POM with BOM/properties/
  dependencyManagement/modules, Spring Boot app module with high/low/dynamic
  routes, JPA entities, Flyway migration, `application.yml`,
  `application-dev.properties`, test-only decoy sources/config, and denied
  sentinel files.
- `tests/fixtures/java-gradle-spring/` — Kotlin DSL settings/build files,
  `libs.versions.toml`, Spring Boot app + shared library modules, routes,
  entities, environment/config usage, Flyway migration, config/profiles,
  test-only decoys, denied sentinel files.
- `docs/handoffs/phase-4a.md` — this handoff.

Files changed:

- `src/detect/registry.ts` — registers `javaDetector` after the Node detector.
- `src/manifest/schema.ts` — additive optional runtime schema fields described
  above.
- `src/manifest/builder.ts` — runtime aggregation and conditional emission.
- `src/render/json.ts` — canonical ordering for `runtime`/`runtimes`.
- `src/render/markdown.ts` — runtime rendering.
- `docs/plan.md` — Phase 4a checkboxes checked; progress row set to
  `complete (2026-12-18)`.

Public interfaces:

- `detectJava(context: DetectorContext): Promise<DetectionResult>`;
  `javaDetector: EcosystemDetector` (`id: "java"`).
- `RuntimeSchema`/`RuntimeInfo`: `{ name: string; version: string | null;
  basis: "declared" | "heuristic" | ... }`; optional `Component.runtime` and
  `SystemInfo.runtimes`.
- Internal detector helpers exported for tests/modules: `parseMaven`,
  `parseGradle`, `analyzeSource`, `scanSpringSource`, `extractRoutes`,
  `detectFrameworksFor`, `detectRuntime`, `inferDatabaseEngine`,
  `hasJpaSignals`, `readConfigFile`, `mergeConfigFile`, `finalizeConfig`,
  `isFlywayMigration`, `extractCreateTableNames`, `extractFlywayTables`,
  `buildDatabaseInfo`, plus shared helpers in `common.ts`/`source.ts`.
- `DetectorFlags` integration: `routes`, `database`, and `config` flags gate
  the corresponding Spring sub-extractors; `java` gates the detector itself.

Decisions:

- Maven-derived facts use `basis: "declared"`; Gradle files are parsed as text
  so all Gradle-derived facts/dependencies/frameworks use
  `basis: "heuristic"`. Maven dependency `scope` is preserved (`compile`
  default; test scopes go to `dependencies.dev`; other scopes stay runtime).
- Maven dependency versions are resolved from explicit declarations, then
  local/parent `dependencyManagement`, then imported local BOMs. Managed
  dependencies use `managed: true` and a resolved specifier when available;
  unresolved versions remain `specifier: null`, `managed: true`.
- Internal Maven module dependencies are moved from runtime dependencies into
  `dependencies.internal` as `{ name: "groupId:artifactId", specifier, basis:
  "declared" }` with a workspace edge from the dependent module to the target
  module directory. Gradle project dependencies become
  `{ name: ":project", specifier: null, basis: "heuristic" }` with a workspace
  edge; Gradle platform/BOM declarations are not emitted as runtime
  dependencies but mark versionless dependencies as managed.
- Component ids are POSIX relative directories (`"."` for root); names come
  from Maven `artifactId`, Gradle project name, or settings
  `rootProject.name`. Root synthesizes as `workspace-root` when modules exist;
  modules with Spring Boot app signals/entrypoints become `application`,
  modules with build files or JVM files become `library`. Maven `<modules>`,
  Gradle settings includes, and project dependencies all produce
  `type: "workspace"` edges.
- Spring routes are extracted only from non-test `src/main` sources. Static
  string literals are `confidence: "high"`; same-file constants, mapping
  arrays with constants, and dynamic expressions are `low` with `:dynamic`
  fallback where needed. All routes are `framework: "spring"`,
  `basis: "heuristic"`, source `relative/path:line`. Per-component route
  output is capped at 200 with a warning.
- Config parsing collects keys only (never values) from properties/YAML/YAML
  under `application*`/`bootstrap*` config files; profiles come from filenames
  (e.g. `application-dev.properties` → `dev`); only
  `server.servlet.context-path` is surfaced as `config.basePath` and is passed
  through `context.redact`. Malformed YAML warns and skips.
- Environment heuristics derive canonical UPPER_SNAKE names from `@Value`
  placeholders (including Kotlin escaped `\${...}` and defaults after `:`),
  `@ConfigurationProperties` prefixes, and `System.getenv("...")`. All are
  `basis: "heuristic"`, `confidence: "medium"`, with sensitivity via
  `isSensitiveName`.
- JPA entities become `basis: "heuristic"` tables using `@Table(name=...)` or
  snake_case class names; Flyway migrations are discovered only under
  `src/main/resources/db/migration/**/*.sql`, strip SQL comments, and extract
  `CREATE TABLE [IF NOT EXISTS]` tables. Database engine is inferred only from
  JDBC driver dependencies (never from JDBC URL/config values); ORM is `jpa`
  when JPA signals/entities exist; `migrations` is `flyway` when migrations
  are found.
- Denied files (`.env*` except allow-listed key sources, `credentials*`,
  `secrets*`, etc.) are never read; source/config/migration scanning also
  skips test paths and denied build paths.

Verification:

- `pnpm format` — ran Biome write; clean after fixes.
- `pnpm typecheck` — passed (`tsc --noEmit`).
- `pnpm test` — 114 tests, 18 suites, 114 pass, 0 fail.
- `pnpm lint` — passed (Biome, 120 files).
- `pnpm build` — passed (`dist/cli.js`, ~211.73 kB).
- Built-CLI smoke under `/tmp/opencode`:
  - `node dist/cli.js scan tests/fixtures/java-maven-multimodule --format json --stdout`
    → exit 0, no stderr; `validate` → valid manifest (schemaVersion 1).
  - Same Maven fixture with `--strict` → exit 0; validate passed; low-confidence
    dynamic/constant routes dropped, high-confidence routes retained.
  - `node dist/cli.js scan tests/fixtures/java-gradle-spring --format json --stdout`
    → exit 0, no stderr; validate passed; components `.`, `app`, `shared` with
    Kotlin runtime and heuristic provenance.
  - Gradle fixture `--format markdown --stdout` → exit 0.
  - No `repospectra*` artifacts or temp files left in fixtures/repo.

Known limitations:

- No network or build execution: Maven BOM/import resolution only works when
  the imported POM is present locally in the scanned repository (or through a
  local parent chain); external parent/BOM versions remain unresolved.
- Maven profiles only support `activeByDefault` profiles; non-default profiles
  are warned and ignored. Version ranges/property expressions beyond simple
  local `${...}` interpolation are not resolved.
- Gradle parsing is intentionally regex/text-based; it covers common
  Kotlin/Groovy DSL declarations, catalogs, platforms, project deps, and
  configurations, but custom build scripts, convention plugins, complex
  `apply(from=...)`, and dynamic dependency logic are not evaluated.
- Spring source scanning is lightweight and heuristic: annotation aliases,
  meta-annotations, full constant evaluation across files, Kotlin shorthand
  rules, and compiler-resolved annotations are not modeled. Route cap is 200
  per component.
- Config extraction emits keys/profiles and only the context path value;
  Spring profile activation via config properties and YAML anchors/merge keys
  are not expanded beyond standard YAML parsing. Values are intentionally
  discarded.
- Liquibase is deferred. JPA entity extraction requires a class declaration
  with a body and handles simple `@Table`/class-name naming only.
- Database engine inference uses dependency coordinates only; JPA/Flyway
  table names are heuristic and may duplicate or miss quoted/schema-qualified
  variants.

Next phase needs (Phase 4b — Python, Go, Rust):

- Register each new ecosystem detector in `src/detect/registry.ts` and keep
  detector flags (`routes`, `database`, `config`, plus ecosystem flags) gated
  consistently with the Java and Node implementations.
- Reuse `readOptionalText`, redaction/deny-list protections, ownership helpers,
  deterministic sorting, and additive optional schema patterns from this phase.
- Follow the existing fixture/test conventions: fixtures excluded from
  `tsconfig` but Biome-clean; tests use `/tmp/opencode` temp dirs via
  `tests/support.ts` and never read denied sentinel files.
- Phase 4b should not change existing Node/Java output ordering/fields unless
  adding optional fields is required and reported as an interface addition.
