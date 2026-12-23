# Phase 10 handoff

Status: complete (2026-12-23)

Summary: Added `repospectra validate <file> --audit`, a deterministic
leak-audit mode for manifests. The audit reuses the redactor's shared token
patterns, reports JSON paths and rule IDs only (never suspected values), and
exits `1` on findings, `0` when clean, while invalid input still exits `2`.
No schema change, no network, and no scanned-repo execution.

## What was built

- **Audit module:** `src/manifest/audit.ts` exports `auditManifest(manifest)`,
  `auditString(value)`, `AuditRule`, `AuditFinding`, and
  `MAX_AUDIT_FINDINGS` (200). It walks the validated manifest, applies leak
  rules to every string, dedupes by path+rule, and sorts findings by path then
  rule for deterministic output.
- **Rule families:** `pem-private-key`, `aws-access-key`, `github-token`,
  `slack-token`, `jwt`, `url-userinfo`, `sensitive-assignment`, `home-path`,
  and `email`. All patterns are imported from `src/util/redact.ts` so audit
  and redaction cannot drift. URL userinfo spans are masked before the email
  rule so `scheme://user:pass@host` is not double-reported.
- **Shared redactor exports:** `src/util/redact.ts` now exports its token
  patterns, `isSensitiveName`, and a new `containsPemPrivateKey` helper; the
  PEM scan was refactored into a shared `pemBlockAt` walker without changing
  redaction behavior.
- **Placeholder handling:** fixed redaction tokens (`[REDACTED]`, `<email>`,
  `~`), empty/quoted-empty values, and null-ish literals are not leaks.
  Sensitive config/env **key names** alone are not leaks; only assignments
  with a non-empty, non-placeholder value trigger `sensitive-assignment`.
- **CLI:** `validate` accepts `--audit`; help, usage lines, and exit-code docs
  were updated. `--audit` is rejected on `scan`/`init`/`hook` by the existing
  unknown-option errors. Validation errors take precedence over audit
  findings (exit `2` wins over `1`).
- **No entropy heuristic:** detection is signature-based only, matching the
  documented "best-effort, not a general secret scanner" posture.

## Files added/changed

- Added: `src/manifest/audit.ts`, `tests/audit.test.ts`, this handoff.
- Changed: `src/cli.ts` (`--audit` parsing, help, exit codes),
  `src/util/redact.ts` (shared exports), `README.md`, `SECURITY.md`,
  `docs/integrations.md`, `docs/testing.md`, `CHANGELOG.md`, `docs/plan.md`.

## Public interfaces

- New exported types/functions: `AuditRule`, `AuditFinding`,
  `auditManifest`, `auditString`, `MAX_AUDIT_FINDINGS` from
  `src/manifest/audit.ts`; `containsPemPrivateKey` plus the token pattern
  constants from `src/util/redact.ts`.
- CLI: `validate <file> [--audit]`. Exit codes: `0` clean, `1` findings,
  `2` invalid input. Manifest schema and `schemaVersion` are unchanged; no
  manifest fields were added.

## Verification

- `pnpm test` — 178 tests, 29 suites, all pass (7 new audit tests).
- `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm smoke:package` — pass.
- `git diff --check` — pass.
- Audit tests cover every rule family, false-positive guards (key names,
  placeholders, relative paths, git SHAs, UUIDs, normal scripts), ordering,
  cap, exit-code precedence, value-free output, and repeat determinism.

## Known limitations

- Signature-based only: novel or obfuscated secret formats are not detected.
- No entropy heuristic and no free-text interpretation, by design.
- Findings are capped at 200 per manifest; the cap is deterministic but the
  CLI does not currently announce truncation.
- The audit runs on the validated manifest object; it does not re-scan source
  files or audit manifests produced by older schema versions beyond what
  `validateManifest` accepts.

## Next phase needs

- Consider a `--audit` truncation note and CI template usage once real-world
  manifests are audited.
- The `chunks` NDJSON renderer and structured `diagnosticsSummary` remain the
  next planned features.
