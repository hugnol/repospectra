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
- Use `.github/PULL_REQUEST_TEMPLATE.md` for every pull request description and
  complete all sections accurately.
- Before finishing: update `docs/plan.md` and write `docs/handoffs/phase-<N>.md`.
- If a shared interface must change, document it in the handoff and stop.

## Commands

pnpm install
pnpm test
pnpm typecheck
pnpm lint
pnpm build
node dist/cli.js scan .
