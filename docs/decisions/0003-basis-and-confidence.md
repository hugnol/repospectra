# ADR 0003: Basis and Confidence

## Status

Accepted

## Context

Derived facts vary in reliability, and downstream consumers need to know how
each fact was obtained without turning provenance into prose or losing
determinism.

## Decision

Derived manifest items carry `basis` (`declared`, `resolved`, `heuristic`, or
`config`). `confidence` (`high`, `medium`, `low`) is mandatory on routes and on
heuristic env findings (enforced by the schema). Where a source location or
value exists, items carry `source` (for example `docs.readme`, env `source`,
route/table `source`); dependency/framework entries rely on `basis` and their
declared/resolved fields. Every derived item is included in the strict schema,
and builder normalization uses basis precedence when deduping env/table entries
(`declared` < `config` < `resolved` < `heuristic`).

`--strict` omits only low-confidence heuristic findings (currently routes and
env names with `basis: "heuristic"` and `confidence: "low"`); medium/high
findings and non-route/env fields remain. Warnings go to stderr only and never
appear inside the manifest. Heuristic means static pattern/text/annotation
extraction without compiler or runtime resolution; `resolved` means parsed from
a local lockfile (currently pnpm importers); `declared` means read directly from
a manifest/build file; `config` means supplied by configuration.
