import type {
	Dependency,
	Framework,
	RuntimeInfo,
} from "../../../manifest/schema.ts";
import { allDependencies, type CrateFacts } from "./cargo.ts";
import { compareStrings } from "./common.ts";

/**
 * Curated Rust framework fingerprints. Names are the actual crate names so
 * every entry is verifiable against `Cargo.toml` (after workspace/path
 * resolution). ORMs and database drivers are intentionally excluded — they are
 * reported under `database` instead.
 */
const FRAMEWORK_CRATES = new Set([
	"axum",
	"actix-web",
	"rocket",
	"warp",
	"tide",
	"tonic",
	"tower",
	"tower-http",
	"tokio",
	"leptos",
	"yew",
	"dioxus",
]);

const ORM_CRATES = new Map<string, string>([
	["diesel", "diesel"],
	["sea-orm", "sea-orm"],
	["sqlx", "sqlx"],
]);

const ENGINE_BY_CRATE = new Map<string, string>([
	["postgres", "postgresql"],
	["tokio-postgres", "postgresql"],
	["postgres-types", "postgresql"],
	["mysql", "mysql"],
	["mysql_async", "mysql"],
	["mysql-common", "mysql"],
	["rusqlite", "sqlite"],
	["libsqlite3-sys", "sqlite"],
	["sqlite", "sqlite"],
	["sqlite3", "sqlite"],
	["mongodb", "mongodb"],
	["tiberius", "mssql"],
]);

const ENGINE_PRIORITY = ["postgresql", "mysql", "sqlite", "mongodb", "mssql"];

export function detectFrameworks(facts: CrateFacts): Framework[] {
	const specifiers = new Map<string, string | null>();
	for (const dependency of allDependencies(facts)) {
		if (
			FRAMEWORK_CRATES.has(dependency.name) &&
			!specifiers.has(dependency.name)
		) {
			specifiers.set(dependency.name, dependency.specifier ?? null);
		}
	}
	return [...specifiers.entries()]
		.sort(([left], [right]) => compareStrings(left, right))
		.map(([name, version]) => ({
			name,
			version,
			basis: "declared" as const,
		}));
}

export function detectRuntime(facts: CrateFacts): RuntimeInfo | null {
	if (facts.rustVersion === null) {
		return null;
	}
	return { name: "rust", version: facts.rustVersion, basis: "declared" };
}

function featuresFor(facts: CrateFacts, dependency: Dependency): Set<string> {
	return facts.depFeatures.get(dependency.name) ?? new Set();
}

export function inferOrm(facts: CrateFacts): string | null {
	const matches = allDependencies(facts)
		.filter((dependency) => ORM_CRATES.has(dependency.name))
		.map((dependency) => dependency.name)
		.sort(compareStrings);
	const first = matches[0];
	return first === undefined ? null : (ORM_CRATES.get(first) ?? null);
}

export function inferDatabaseEngine(facts: CrateFacts): string | null {
	const engines = new Set<string>();
	for (const dependency of allDependencies(facts)) {
		const crateEngine = ENGINE_BY_CRATE.get(dependency.name);
		if (crateEngine !== undefined) {
			engines.add(crateEngine);
		}
		const features = featuresFor(facts, dependency);
		if (
			dependency.name === "sqlx" ||
			dependency.name === "diesel" ||
			dependency.name === "diesel-async"
		) {
			if (features.has("postgres") || features.has("postgresql")) {
				engines.add("postgresql");
			}
			if (features.has("mysql")) {
				engines.add("mysql");
			}
			if (features.has("sqlite")) {
				engines.add("sqlite");
			}
			if (features.has("mssql")) {
				engines.add("mssql");
			}
		}
		if (dependency.name === "sea-orm") {
			if (features.has("sqlx-postgres")) {
				engines.add("postgresql");
			}
			if (features.has("sqlx-mysql")) {
				engines.add("mysql");
			}
			if (features.has("sqlx-sqlite")) {
				engines.add("sqlite");
			}
		}
	}
	for (const engine of ENGINE_PRIORITY) {
		if (engines.has(engine)) {
			return engine;
		}
	}
	return null;
}
