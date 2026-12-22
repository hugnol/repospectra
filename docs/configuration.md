# Configuration

`repospectra` reads an optional JSON config from the scan root:

```text
<scan-root>/repospectra.config.json
```

Use `--config <file>` to load a different config file (resolved relative to the
current working directory). If no config file exists, built-in defaults are
used. `repospectra init [dir] [--stack <list>]` writes a minimal default config;
`--stack` scopes it to selected ecosystems.

The schema is strict: unknown keys, unknown formats, unknown detector names,
invalid glob patterns, and output paths that escape the scan root are fatal
(exit `2`). Every section is optional.

## Full example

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
	"limits": {
		"maxFiles": 20000,
		"maxFileBytes": 1048576
	}
}
```

## Field reference

### `system` — optional identity overrides

| Field                | Type   | Default                                            | Description                                                                   |
| -------------------- | ------ | -------------------------------------------------- | ----------------------------------------------------------------------------- |
| `system.id`          | string | Derived from git remote, package name, or dir name | Explicit system identifier; takes precedence over all derived values.         |
| `system.name`        | string | Root package name or scan directory name           | Explicit display name; takes precedence over derived names.                   |
| `system.description` | string | Root README first paragraph, else `null`           | Explicit description; redacted and capped at 280 characters like README text. |

Identity precedence:

| Field                | Precedence                                                                                          |
| -------------------- | --------------------------------------------------------------------------------------------------- |
| `system.id`          | `config.system.id` → normalized git remote (`github.com/owner/repo`) → root package name → dir name |
| `system.name`        | `config.system.name` → root package name → dir name                                                 |
| `system.description` | `config.system.description` → first meaningful root README paragraph → `null`                       |

### `output` — renderer targets

| Field                   | Type   | Default                                            | Description                                                                       |
| ----------------------- | ------ | -------------------------------------------------- | --------------------------------------------------------------------------------- |
| `output.dir`            | string | `"."`                                              | Output directory, relative to the scan root.                                      |
| `output.files`          | array  | JSON `repospectra.json`, Markdown `repospectra.md` | Ordered list of `{ "format", "path" }` outputs.                                   |
| `output.files[].format` | string | —                                                  | Registered renderer format (`json`, `markdown`).                                  |
| `output.files[].path`   | string | —                                                  | File path relative to `output.dir`. Absolute paths and `..` escapes are rejected. |

`--format` selects formats for one run (using configured paths when present);
`--out` writes a single format to a scan-root-relative path and ignores
`output.dir`.

### `detectors` — feature flags

All detector flags default to `true`.

| Flag       | Type    | Controls                                                                                            |
| ---------- | ------- | --------------------------------------------------------------------------------------------------- |
| `node`     | boolean | Node/pnpm ecosystem detector.                                                                       |
| `java`     | boolean | Java/Kotlin and Spring Boot detector (Maven/Gradle).                                                |
| `python`   | boolean | Python detector (PEP 621, Poetry, uv, requirements).                                                |
| `airflow`  | boolean | Airflow DAG/asset/plugin/connection extraction inside the Python detector; requires `python: true`. |
| `go`       | boolean | Go module/workspace detector.                                                                       |
| `rust`     | boolean | Rust Cargo workspace detector.                                                                      |
| `routes`   | boolean | Route extraction inside ecosystem detectors.                                                        |
| `database` | boolean | Database/ORM/table extraction inside ecosystem detectors.                                           |
| `config`   | boolean | Env names, Spring config extraction, and universal Helm chart enrichment.                           |
| `docs`     | boolean | Universal docs/README enrichment (`docs.readme`, `docs.files`, README description).                 |

Note: `config` is the detector flag name for env and Spring config extraction;
it is not the config file itself.

#### Stack presets

All detectors ship in the single package; stack presets are a convenience for
turning ecosystem detectors on or off without splitting installs.

| Usage                    | Behavior                                                                                                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `init --stack node`      | Writes a config with only `node` enabled among ecosystem detectors; shared `routes`, `database`, `config`, and `docs` remain enabled.                         |
| `init --stack node,rust` | Multiple stacks can be comma-separated or repeated.                                                                                                           |
| `scan --stack node`      | Overrides ecosystem flags for that run: selected stacks become `true` and unselected ecosystems `false`. Shared extractor flags keep their configured values. |
| `--stack all`            | Enables all ecosystem detectors; default for `init` and when `--stack` is omitted. `all` cannot be combined with named stacks.                                |

Valid stack names are `all`, `node`, `java`, `python`, `go`, and `rust`
(case-insensitive, surrounding whitespace trimmed). `python` includes the
Airflow sub-detector and non-Python selections disable it; there is no separate
`airflow` stack. Selecting a stack overrides a configured `airflow` value just
as it overrides ecosystem values. Unknown or ambiguous stack lists are usage
errors (exit `1`). Stack selection never changes shared
extractor flags; Helm chart enrichment is controlled by `config` and still runs
for `Chart.yaml` files on any supported component. Config files generated by
`init --stack ...` are also honored by pre-commit hooks and CI checks, making
the selection persistent without CLI flags.

### `include` and `ignore` — collection scope

| Field     | Type     | Default | Description                                                                          |
| --------- | -------- | ------- | ------------------------------------------------------------------------------------ |
| `include` | string[] | `[]`    | Allowlist of repository-relative POSIX globs. Empty means all paths eligible.        |
| `ignore`  | string[] | `[]`    | Exclusion globs; evaluated after `include` and always wins. Supports `!` re-include. |

`include` is a pure allowlist (no `!` negation). `ignore` is ordered: later
matching patterns win, and a leading `!` re-includes a path. Use `./name` to
match only root-level files.

Glob syntax:

| Pattern | Meaning                                       |
| ------- | --------------------------------------------- |
| `*`     | Matches within one path segment (no `/`).     |
| `**`    | Matches across path segments (including `/`). |
| `?`     | Matches one character within a segment.       |
| `dir/`  | Treated as `dir/**` (directory contents).     |

Patterns containing `/` match the full relative path; patterns without `/`
match any path segment at any depth. Absolute paths and `..` segments are
invalid config.

### `limits` — scan guard rails

| Field                 | Type   | Default   | Description                                                                                   |
| --------------------- | ------ | --------- | --------------------------------------------------------------------------------------------- |
| `limits.maxFiles`     | number | `20000`   | Maximum indexed files after `include`/`ignore`. Exceeding is fatal (exit `1`).                |
| `limits.maxFileBytes` | number | `1048576` | Maximum bytes read per file. Optional files are skipped with a warning; essential files fail. |

CLI overrides `--max-files <n>` and `--max-file-bytes <n>` apply for a single
run without modifying the config file.

## Validation and exit behavior

- Invalid JSON, unknown keys, invalid values, unknown formats, invalid glob
  patterns, or output paths escaping the scan root are config errors (exit `2`).
- Missing `--config` file is a config error; a missing default config file is
  treated as an empty config with defaults.
- `repospectra init` never overwrites an existing config without `--force`.
- CLI flags override config limits for one run only (`--max-files`,
  `--max-file-bytes`) and ecosystem detector selection (`--stack`); output
  selection flags (`--format`, `--out`, `--stdout`, `--check`) are described in
  the README.
