# Manifest Schema (v1)

The manifest is the canonical product of `repospectra`. Schema version `1`
lives in `src/manifest/schema.ts` as strict zod objects: unknown keys are
rejected so schema drift fails loudly. `src/manifest/validate.ts` additionally
checks duplicate component ids, dangling graph edges, and absolute path-like
fields. `repospectra validate <file>` prints issues to stderr and exits `2` on
any schema or integrity failure.

Compatibility rules:

- `schemaVersion` is the integer `1`. Breaking changes bump it.
- Additive optional fields do not bump the schema version. Optional fields are
  omitted when empty/absent where noted.
- Objects are strict; array order is deterministic presentation owned by the
  builder, while validation does not require a particular order.

## Top-level shape

| Field           | Type                     | Semantics                                                                          |
| --------------- | ------------------------ | ---------------------------------------------------------------------------------- |
| `schemaVersion` | `1`                      | Literal schema version.                                                            |
| `generator`     | `{ name, version }`      | Tool name (`repospectra`) and package version (`0.1.0`).                           |
| `generatedAt`   | ISO datetime, optional   | Omitted by default; included only when `--timestamp` is passed.                    |
| `repository`    | object                   | Scan root identity and git metadata.                                               |
| `system`        | object                   | Aggregated system identity, languages, runtimes, tooling, frameworks, databases.   |
| `components`    | array                    | Discovered components, sorted by `id`; the root `"."` component is always present. |
| `graph`         | `{ edges: GraphEdge[] }` | Workspace/module relationships between component ids.                              |

### `repository`

| Field  | Type             | Semantics                                                                     |
| ------ | ---------------- | ----------------------------------------------------------------------------- |
| `name` | non-empty string | Scan root directory basename.                                                 |
| `root` | `"."`            | Always the repo-relative root.                                                |
| `vcs`  | object or `null` | Git metadata, or `null` when not a git working tree or no commit/HEAD exists. |

`vcs` (when non-null):

| Field    | Type             | Semantics                                                                                                                             |
| -------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `type`   | `"git"`          | VCS kind.                                                                                                                             |
| `remote` | string or `null` | Normalized `origin` remote (`host/owner/repo` with protocol, userinfo, scp colon, `.git`, and slashes stripped), or `null` if absent. |
| `head`   | string           | Current commit SHA.                                                                                                                   |
| `branch` | string or `null` | Branch name, or `null` for detached HEAD/unavailable branch.                                                                          |
| `dirty`  | —                | Not emitted in v1.                                                                                                                    |

### `system`

| Field             | Type                                   | Semantics                                                                                                                                                                                                                                                      |
| ----------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`              | non-empty string                       | Precedence: config `system.id` → normalized git `remote` → root package name hint → scan directory name.                                                                                                                                                       |
| `name`            | non-empty string                       | Precedence: config `system.name` → root package name hint → scan directory name.                                                                                                                                                                               |
| `description`     | string or `null`                       | Precedence: config `system.description` → first meaningful paragraph of the root README → `null`. Config and README descriptions are redacted and capped at 280 characters (word-boundary preference plus `…` when truncated); README bodies are never copied. |
| `languages`       | `{ name, files }[]`                    | File counts by extension map over the collected file index, sorted by language `name`.                                                                                                                                                                         |
| `runtimes`        | `{ name, version, basis }[]`, optional | Additive optional field; unique runtime tuples aggregated from components, sorted by `name`, `version`, `basis`; omitted when empty.                                                                                                                           |
| `packageManagers` | string[]                               | Unique sorted hints from ecosystems (for example `pnpm@12.29.0`, `maven`, `gradle`, `uv`, `pip`, `go`, `cargo`).                                                                                                                                               |
| `buildSystems`    | string[]                               | Unique sorted hints (`turbo`, `nx`, `lerna`, `maven`, `gradle`, `go`, `cargo`).                                                                                                                                                                                |
| `frameworks`      | `Framework[]`                          | First-seen-per-name aggregation from components then system hints, sorted by `name`.                                                                                                                                                                           |
| `databases`       | `{ engine, orm }[]`                    | Distinct nullable `engine`/`orm` pairs from components then hints, sorted by `engine` then `orm`.                                                                                                                                                              |

### `components[]`

| Field          | Type                              | Semantics                                                                                                                                                                                                                                        |
| -------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`           | non-empty string                  | Component identity: POSIX relative directory from repo root (`"."` for root). Graph edges reference `id`, never names.                                                                                                                           |
| `name`         | non-empty string                  | Display name derived from package/module/project metadata, or directory basename fallback.                                                                                                                                                       |
| `path`         | non-empty string                  | POSIX relative component directory (same as `id`).                                                                                                                                                                                               |
| `kind`         | enum                              | `application`, `service`, `library`, `tool`, `workspace-root`, or `unknown`.                                                                                                                                                                     |
| `ecosystem`    | non-empty string                  | `node`, `java`, `python`, `go`, `rust`, or `unknown` for the fallback root.                                                                                                                                                                      |
| `language`     | string or `null`                  | Primary component language (`typescript`, `javascript`, `java`, `kotlin`, `python`, `go`, `rust`, etc.) or `null`.                                                                                                                               |
| `runtime`      | `RuntimeInfo` or `null`, optional | Additive optional field: `{ name, version: string \| null, basis }`; currently emitted by Java/Kotlin, Python, Go, and Rust when detected; omitted by Node.                                                                                      |
| `entrypoints`  | string[]                          | Relative entrypoint file patterns/paths, unique and sorted.                                                                                                                                                                                      |
| `scripts`      | map string→string                 | Script names to command values, keys sorted. Values are redacted where derived from scanned files; Markdown shows names only.                                                                                                                    |
| `dependencies` | object                            | `{ runtime: Dependency[], dev: Dependency[], internal: Dependency[] }`. Each list is deduped by `name` (first occurrence wins) and sorted by `name`. Internal workspace/module dependencies are referenced by component ids in `graph.edges`.    |
| `frameworks`   | `Framework[]`                     | Curated dependency fingerprints: `{ name, version: string \| null, basis }`, deduped by name/version/basis and sorted by name, version, basis. Airflow facts without a declared Airflow dependency add a heuristic `apache-airflow` fingerprint. |
| `env`          | `EnvVar[]`                        | Environment variable names only, deduped by name (basis precedence) and sorted by name.                                                                                                                                                          |
| `config`       | `{ keys, profiles, basePath }`    | Config keys and profiles (names only), and optional redacted Spring context path as `basePath` (never rewritten into routes). `keys`/`profiles` unique sorted; `basePath` string or `null`.                                                      |
| `routes`       | `Route[]`                         | Heuristic route findings, deduped by path/method/source/framework and sorted by path, method, source, framework.                                                                                                                                 |
| `database`     | object or `null`                  | `{ engine, orm, migrations, tables }` or `null` when no database facts are found.                                                                                                                                                                |
| `docs`         | `{ readme, files }`               | `readme`: nearest README path (candidate order `README.md`, `readme.md`, `README`, `README.mdx`) or `null`; `files`: additive `string[]` of owned docs files, unique sorted, capped at 100 per component.                                        |
| `airflow`      | `AirflowInfo`, optional           | Additive Airflow DAG/plugin/connection facts. Omitted when no Airflow facts are found.                                                                                                                                                           |

#### `Dependency`

| Field       | Type                       | Semantics                                                                                                                                                                              |
| ----------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`      | non-empty string           | Dependency/coordinate/module name.                                                                                                                                                     |
| `specifier` | string or `null`, optional | Declared/managed version or specifier (catalog-resolved where available; redacted). Nullable when unresolved (for example managed Maven/Gradle versions without a resolved specifier). |
| `resolved`  | string or `null`, optional | Resolved version from an offline lockfile parser; `null` means not resolved without executing tooling. Currently pnpm lockfile importers only.                                         |
| `scope`     | string or `null`, optional | Ecosystem scope (`runtime`/`dev` for Node; `direct`/`indirect` for Go; Maven `compile`, `test`, etc. as emitted).                                                                      |
| `managed`   | boolean, optional          | `true` when BOM/parent/platform-managed (Maven/Gradle), `false` for direct Node declarations.                                                                                          |
| `basis`     | `Basis`                    | Provenance; `resolved` when a resolved version from a lockfile set it, otherwise `declared`/`heuristic` per source.                                                                    |

#### `EnvVar`

| Field        | Type                   | Semantics                                                                                                     |
| ------------ | ---------------------- | ------------------------------------------------------------------------------------------------------------- |
| `name`       | non-empty string       | Variable name only; values are never emitted.                                                                 |
| `source`     | string                 | Repo-relative key-file path (`.env.schema`/`.env.example`) or `path:line` for source reference.               |
| `sensitive`  | boolean                | Tokenized name classification (secret/token/password/key/auth/credential/DSN and database-ish `*_URL` names). |
| `basis`      | `Basis`                | `declared` for env key files, `heuristic` for source references.                                              |
| `confidence` | `Confidence`, optional | Required by schema when `basis` is `heuristic`; currently `medium` for heuristic env references.              |

#### `Route`

| Field        | Type             | Semantics                                                                                                                                                     |
| ------------ | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `method`     | non-empty string | HTTP method (`GET`, `POST`, ... or `ALL` for method-less/Next route handlers).                                                                                |
| `path`       | string           | Normalized route path (templates/constants use `:param`/`:dynamic` fallbacks).                                                                                |
| `source`     | string           | Repo-relative `path:line` source (`:1` for file-based routes).                                                                                                |
| `framework`  | string           | `hono`, `express`, `next`, `tanstack-router`, `spring`, `fastapi`, `flask`, `gin`, `echo`, `chi`, `fiber`, `gorilla-mux`, `axum`, `actix-web`, `rocket`, etc. |
| `confidence` | `Confidence`     | `high` for static Spring literals; `medium` for static regex/file route literals; `low` for constants/dynamic/template segments.                              |
| `basis`      | `Basis`          | Route extraction is `heuristic`.                                                                                                                              |

#### `Table` and `DatabaseInfo`

`database.tables[]`: `{ name, source, basis }`, where `name` is the SQL/ORM
table name, `source` is an optional/nullable repo-relative file path, and
`basis` is required (currently `heuristic` for source/migration/entity
extraction). Table lists dedupe by `name` (basis precedence then source) and
sort by `name`, then `basis`, then `source`.

`database`: `{ engine: string | null, orm: string | null, migrations:
string | null, tables: Table[] }`. `migrations` reports detected tooling such
as `drizzle`, `prisma`, `sql`, `flyway`, `alembic`, `golang-migrate`, `goose`,
or `diesel`/`sqlx` where applicable.

#### `AirflowInfo`

`components[].airflow` is an optional strict object with `dags`, `plugins`, and
`connections` arrays. It is omitted when all three would be empty. Every DAG,
asset, plugin, and connection is statically derived with `basis: "heuristic"`
and `confidence: "medium"`. Sources are repository-relative POSIX `path:line`
references. Airflow relationships never become `graph.edges`.

Each DAG has:

| Field            | Type                     | Semantics                                                                                         |
| ---------------- | ------------------------ | ------------------------------------------------------------------------------------------------- |
| `id`             | non-empty string         | Static classic/TaskFlow DAG ID, or the decorated function/asset name when implicit.               |
| `source`         | string                   | Constructor/decorator `path:line`.                                                                |
| `schedule`       | string or `null`         | Static `schedule`/`schedule_interval` string; asset-based or dynamic schedules are `null`.        |
| `tasks`          | `AirflowTask[]`          | `{ id, operator, source }`; TaskFlow operators are `@task` or `@asset`.                           |
| `taskGroups`     | string[]                 | Static task-group IDs, unique and sorted.                                                         |
| `dependencies`   | `AirflowDependency[]`    | `{ from, to, source }` task-ID pairs from static `>>`/`<<` and TaskFlow/XCom argument references. |
| `producedAssets` | `AirflowProducedAsset[]` | Static outlets and implicit `@asset` outputs.                                                     |
| `consumedAssets` | `AirflowConsumedAsset[]` | Static inlets and asset-based schedules.                                                          |
| `basis`          | `"heuristic"`            | Static source analysis provenance.                                                                |
| `confidence`     | `"medium"`               | Confidence for statically known facts.                                                            |

Produced assets contain nullable `name`, `uri`, and `group`, a sorted unique
`tasks` array of producer task IDs, `source`, `basis`, and `confidence`. Equal
asset name/URI/group tuples within a DAG merge and union their producer IDs.
Consumed assets contain the same nullable identity fields plus `via:
"schedule" | "inlet"`, `source`, `basis`, and `confidence`; they do not have a
`tasks` field. `Dataset`/`Asset` and simple `DatasetAlias`/`AssetAlias` facts use
the same shape. Asset URIs have userinfo, query strings, and fragments removed,
then pass through the existing redactor. Dynamic values are omitted rather than
represented by fake URIs.

Plugins are `{ name, source, basis, confidence }` for `AirflowPlugin` subclasses.
Connections are `{ id, source, basis, confidence }` from `AIRFLOW_CONN_*` names
(the suffix is lowercased) and static `get_connection` arguments. Connection
values are never emitted.

Duplicate component contributions union Airflow objects before normalization.
DAGs merge by ID; tasks by ID; dependencies by from/to; produced assets by
name/URI/group; consumed assets by name/URI/group/via; plugins by name; and
connections by ID. Anonymous assets also use source to avoid merging unrelated
anonymous definitions. All arrays and nested producer/group/task-ID lists are
sorted and deduped deterministically.

### `graph.edges[]`

`{ from, to, type }`: `from`/`to` are component ids that must exist; `type` is
`workspace` for workspace/module relationships in v1. Builder drops dangling
edges, dedupes identical from/to/type triples, and sorts by from, to, type.

## Basis, confidence, and precedence

- `Basis` is one of `declared`, `resolved`, `heuristic`, `config`.
- `Confidence` is one of `high`, `medium`, `low`. Heuristic items carry
  confidence where the schema requires it: `Route.confidence` is always
  required, `EnvVar.confidence` is required when `basis` is `heuristic`, Airflow
  DAG/asset/plugin/connection facts always use `medium`, and
  `Table`/`Framework`/`RuntimeInfo` currently have no confidence field.
- Precedence rules:
  - System `id`, `name`, and `description` follow the config/git/package/README
    order above; user-supplied config identity wins over derived values.
  - Env names dedupe by name with basis priority `declared` < `config` <
    `resolved` < `heuristic`, then source, then confidence; declared key-file
    names beat heuristic references.
  - Table duplicates dedupe by name with the same basis priority then source.
  - Component dependencies dedupe by name first-seen; system frameworks keep
    first occurrence by name (components before hints); system databases keep
    first distinct engine/orm pair (components before hints).
  - Contributions with the same component id/path (for example a root
    `package.json` plus `pyproject.toml`) are merged by the builder rather than
    dropping later ecosystems. The primary ecosystem is chosen by deepest-owned
    product source-file count, then language/kind strength and detector order;
    supporting fields are unioned with the existing normalization rules.
- `--strict` drops only items with `basis: "heuristic"` and `confidence:
  "low"` (currently routes and env names). It does not drop tables, medium/high
  confidence findings, or non-heuristic items.

## Path rules

- All emitted paths are repository-relative POSIX paths (`/` separators) from
  the scan root; the root is `"."`.
- No absolute paths, home directories, emails, or config/env values are allowed
  in the manifest.
- The builder rejects absolute path-like fields; `validateManifest` rejects
  absolute `repository.root`, component `id`/`path`/`entrypoints`, docs
  `readme`/`files`, env `source`, route `source`, table `source`, and every
  Airflow DAG/task/dependency/asset/plugin/connection `source`. Free-form
  values (such as scripts) are not path-checked by the validator but their
  absolute-looking/home/email/secret content is redacted or avoided by
  detectors.
- Sources for routes/env/table facts are relative `path` or `path:line` strings;
  env key sources are the relative key file path; docs paths are relative owned
  doc files.

## Sorting and dedupe summary

- Components by `id`; graph edges by `from`, `to`, `type`.
- Entrypoints unique sorted; scripts keys sorted lexicographically.
- Dependencies by `name` within each list, first-seen dedupe.
- Frameworks by `name`, `version`, `basis`, dedupe by tuple.
- Env by `name` (dedupe by name with basis priority/source/confidence).
- Routes by `path`, `method`, `source`, `framework` (dedupe by that key).
- Tables by `name`, `basis` priority, `source` (dedupe by name).
- Config keys/profiles unique sorted; docs files unique sorted.
- Airflow DAGs by `id`; tasks by `id`; dependencies by `from`/`to`; assets by
  name/URI/group (and `via` for consumed); producer tasks and task groups unique
  sorted; plugins by `name`; connections by `id`.
- System languages by name; runtimes by name/version/basis; package managers and
  build systems unique sorted; frameworks by name; databases by engine/orm.

## Minimal example

```json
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
		"packageManagers": ["pnpm@12.29.0"],
		"buildSystems": ["turbo"],
		"frameworks": [
			{ "name": "hono", "version": "^5.0.0", "basis": "declared" }
		],
		"databases": [{ "engine": "sqlite", "orm": "drizzle" }]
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
			"scripts": { "dev": "tsx watch src/index.ts" },
			"dependencies": {
				"runtime": [
					{
						"name": "hono",
						"specifier": "^5.0.0",
						"resolved": "5.2.0",
						"scope": "runtime",
						"managed": false,
						"basis": "resolved"
					}
				],
				"dev": [],
				"internal": [
					{
						"name": "@example/db",
						"specifier": "workspace:*",
						"basis": "declared"
					}
				]
			},
			"frameworks": [
				{ "name": "hono", "version": "^5.0.0", "basis": "declared" }
			],
			"env": [
				{
					"name": "DATABASE_URL",
					"source": "apps/server/.env.example",
					"sensitive": true,
					"basis": "declared"
				}
			],
			"config": { "keys": [], "profiles": [], "basePath": null },
			"routes": [
				{
					"method": "GET",
					"path": "/api/health",
					"source": "apps/server/src/app.ts:12",
					"framework": "hono",
					"confidence": "medium",
					"basis": "heuristic"
				}
			],
			"database": null,
			"docs": {
				"readme": "apps/server/README.md",
				"files": ["apps/server/README.md"]
			}
		},
		{
			"id": "packages/db",
			"name": "@example/db",
			"path": "packages/db",
			"kind": "library",
			"ecosystem": "node",
			"language": "typescript",
			"entrypoints": ["src/index.ts"],
			"scripts": {},
			"dependencies": { "runtime": [], "dev": [], "internal": [] },
			"frameworks": [],
			"env": [],
			"config": { "keys": [], "profiles": [], "basePath": null },
			"routes": [],
			"database": {
				"engine": "sqlite",
				"orm": "drizzle",
				"migrations": "drizzle",
				"tables": [
					{
						"name": "user",
						"source": "packages/db/src/schema.ts",
						"basis": "heuristic"
					}
				]
			},
			"docs": { "readme": null, "files": [] }
		}
	],
	"graph": {
		"edges": [
			{ "from": "apps/server", "to": "packages/db", "type": "workspace" }
		]
	}
}
```
