# ADR 0004: Java/Spring Support

## Status

Accepted

## Context

Java/Spring Boot is a required v1 ecosystem alongside Node, Python, Go, and
Rust. Build tools and frameworks should be analyzed statically without
executing Maven/Gradle or requiring network access.

## Decision

Support Maven (`pom.xml` via `fast-xml-parser`, parent/properties/modules/
dependencyManagement/local BOMs, default profiles only) and Gradle
(`settings.gradle[.kts]`, `build.gradle[.kts]`, `gradle/libs.versions.toml`),
including Kotlin DSL and Kotlin sources, multi-module workspace edges, Spring
Boot sub-detection (entrypoints, controller routes, config keys/profiles/
`server.servlet.context-path` as redacted `basePath`, env-name heuristics, JPA
entities, Flyway SQL), and language runtime fields (additive optional
`Component.runtime` / `SystemInfo.runtimes`).

Maven-derived facts are `declared`; Gradle is parsed as text and marked
`basis: "heuristic"`; never executed. Static Spring route literals are `high`
confidence; constants/dynamic expressions are `low` (dropped by `--strict`).
Config and JDBC values are never emitted: config files yield keys/profiles only,
and database engine is inferred only from driver dependencies, never JDBC URLs.
Liquibase, non-default Maven profiles, external BOM/parent resolution, and
dynamic Gradle logic are deferred or warned/ignored as noted in
`docs/detectors.md`. The other v1 ecosystems (Node/pnpm, Python, Go, Rust)
follow the same static, provenance-carrying detector contract.
