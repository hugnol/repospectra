# Integrations

`repospectra` is designed to run the same way manually, from Git hooks, and in
CI. `scan --check` renders the manifest in memory, never writes files, and exits
`1` when configured outputs are missing or stale. That makes it safe for local
checks, pre-commit hooks, and pipeline gates.

CI examples below pin `repospectra@0.2.0`; update the version when releasing.
See the [configuration guide](configuration.md) for detector flags, stack
presets, and limits.

## Local and manual use

Published package (Node `>=20`):

```bash
npm install -g repospectra
repospectra scan .
repospectra scan . --check
```

One-off runs without a global install:

```bash
npx repospectra scan .
# or
pnpm dlx repospectra scan .
```

Typical package scripts for a repository with `repospectra` as a dev
dependency:

```json
{
	"scripts": {
		"manifest": "repospectra scan . --strict",
		"manifest:check": "repospectra scan . --check --strict"
	}
}
```

Run `npm run manifest` after structural changes, review and commit the generated
`repospectra.json` / `repospectra.md`, then use `npm run manifest:check` in
hooks or CI.

### Stack-scoped runs

Keep all detectors in one install, but restrict a scan to the stacks present in
the repository:

```bash
# Persistent project selection: writes repospectra.config.json
npx repospectra init . --stack node,python

# One-off override for a scan; shared extractors keep their config values
npx repospectra scan . --stack node
npx repospectra scan . --check --strict --stack node,python
```

Available stacks are `all`, `node`, `java`, `python`, `go`, and `rust`
(comma-separated or repeated). `all` cannot be combined with named stacks.
Ecosystem flags are overridden by `--stack`; `routes`, `database`, `config`,
and `docs` remain governed by config. Helm chart enrichment runs under the
`config` flag regardless of selected stack.

## Pre-commit hooks

### Managed native Git hook

Install a managed `.git/hooks/pre-commit` hook (or the directory configured by
`core.hooksPath`):

```bash
# Choose a persistent stack scope first if the repo is not multi-stack
npx repospectra init . --stack node

# Install the hook
npx repospectra hook install .

# Remove it later
npx repospectra hook uninstall .
```

The hook runs the local `node_modules/.bin/repospectra` if present, otherwise
`repospectra` from `PATH`, and executes `scan . --check`. If the project has a
persistent `repospectra.config.json` (for example from `init --stack node`),
the hook uses it automatically. The installer refuses to overwrite or remove a
user-authored hook unless `--force` is passed to `hook install`.

Make sure the manifest files exist and are committed before enabling the hook;
otherwise `--check` correctly fails with a missing-output message.

### pre-commit framework

Add this to `.pre-commit-config.yaml`:

```yaml
repos:
  - repo: local
    hooks:
      - id: repospectra
        name: repospectra manifest check
        entry: npx --no-install repospectra scan . --check --strict
        language: system
        pass_filenames: false
        always_run: true
```

`npx --no-install` requires `repospectra` in the project's local dependencies.
Use `npx --yes repospectra@0.2.0` if you prefer a pinned one-off install.

### Husky

Add a line to `.husky/pre-commit`:

```sh
pnpm exec repospectra scan . --check --strict
```

Use `npx --no-install repospectra ...` or `npm exec -- repospectra ...` for npm
projects.

## CI pipelines

Copyable templates live under [`examples/ci/`](../examples/ci/):

- [`azure-pipelines.yml`](../examples/ci/azure-pipelines.yml)
- [`github-actions.yml`](../examples/ci/github-actions.yml)
- [`gitlab-ci.yml`](../examples/ci/gitlab-ci.yml)

Each template sets up Node 20 and checks committed manifests with:

```bash
npx --yes repospectra@0.2.0 scan . --check --strict
```

If the repository only wants to publish manifests as CI artifacts, replace the
check command with generation and validation:

```bash
npx --yes repospectra@0.2.0 scan . --strict
npx --yes repospectra@0.2.0 validate repospectra.json --audit
```

`validate --audit` fails the pipeline (exit `1`) when the manifest contains
suspected leaks, reporting JSON paths and rule IDs only. Then archive
`repospectra.json` and `repospectra.md` using the CI provider's
artifact mechanism. Keep the command flags consistent between generation and
check mode; a manifest generated without `--strict` fails a `--check --strict`
pipeline.

CI commands work for any repository language (Java, Python, Go, Rust, Node,
etc.) because they only require Node.js; scanned repositories and their
toolchains are never executed. Use `--stack` for one-off scoping when the
repository's `repospectra.config.json` has no persisted stack selection.

## Exit codes and troubleshooting

| Code | Meaning                                                                                                         |
| ---- | --------------------------------------------------------------------------------------------------------------- |
| `0`  | Scan/check succeeded, validation passed, or a clean `validate --audit`                                          |
| `1`  | Usage/scan/render failure, stale or missing `--check` output, `validate --audit` findings, or hook refusal      |
| `2`  | Invalid config, unknown output format, or invalid manifest in `validate` (takes precedence over audit findings) |

- **Stale or missing output**: run `repospectra scan . --strict` to regenerate
  the committed manifest files, review the diff, and commit them.
- **Wrong stack scope**: check `repospectra.config.json` `detectors` flags or
  pass `--stack` to override ecosystem flags for that run.
- **Hook cannot find the command**: install `repospectra` locally as a dev
  dependency or globally on `PATH`; the generated hook prefers
  `node_modules/.bin/repospectra`.
