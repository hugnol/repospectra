import type {
	Dependency,
	Framework,
	RuntimeInfo,
} from "../../../manifest/schema.ts";
import { compareStrings } from "./common.ts";
import type { GoModuleFacts } from "./manifest.ts";

/**
 * Curated Go framework fingerprints, matched by module path prefix. Module
 * paths (rather than short names) are emitted as component dependencies; the
 * short framework names align with route `framework` values.
 */
const FRAMEWORK_MODULES: Array<[string, string]> = [
	["github.com/gin-gonic/gin", "gin"],
	["github.com/labstack/echo", "echo"],
	["github.com/go-chi/chi", "chi"],
	["github.com/gofiber/fiber", "fiber"],
	["github.com/gorilla/mux", "gorilla-mux"],
];

const ORM_MODULE_PREFIXES: Array<[string, string]> = [
	["gorm.io/gorm", "gorm"],
	["entgo.io/ent", "ent"],
	["github.com/uptrace/bun", "bun"],
];

const ENGINE_MODULE_PATTERNS: Array<[RegExp, string]> = [
	[/jackc\/pgx|lib\/pq|gorm\.io\/driver\/postgres/i, "postgresql"],
	[/go-sql-driver\/mysql|gorm\.io\/driver\/mysql/i, "mysql"],
	[
		/mattn\/go-sqlite3|modernc\.org\/sqlite|gorm\.io\/driver\/sqlite|glebarez\/sqlite/i,
		"sqlite",
	],
	[/microsoft\/go-mssqldb/i, "mssql"],
	[/go\.mongodb\.org\/mongo-driver/i, "mongodb"],
	[/go-redis\/redis/i, "redis"],
];

const ENGINE_PRIORITY = [
	"postgresql",
	"mysql",
	"sqlite",
	"mongodb",
	"mssql",
	"redis",
];

function allDependencies(facts: GoModuleFacts): Dependency[] {
	return [
		...facts.dependencies.runtime,
		...facts.dependencies.dev,
		...facts.dependencies.internal,
	];
}

export function detectFrameworks(facts: GoModuleFacts): Framework[] {
	const seen = new Set<string>();
	const frameworks: Framework[] = [];
	for (const dependency of [...allDependencies(facts)].sort((left, right) =>
		compareStrings(left.name, right.name),
	)) {
		for (const [prefix, name] of FRAMEWORK_MODULES) {
			if (
				(dependency.name === prefix ||
					dependency.name.startsWith(`${prefix}/`)) &&
				!seen.has(name)
			) {
				seen.add(name);
				frameworks.push({
					name,
					version: dependency.specifier ?? null,
					basis: "declared",
				});
			}
		}
	}
	return frameworks.sort((left, right) =>
		compareStrings(left.name, right.name),
	);
}

export function detectRuntime(facts: GoModuleFacts): RuntimeInfo | null {
	const version = facts.toolchain ?? facts.goVersion;
	if (version === null) {
		return null;
	}
	return { name: "go", version, basis: "declared" };
}

export function inferOrm(facts: GoModuleFacts): string | null {
	const names = allDependencies(facts).map((dependency) =>
		dependency.name.toLowerCase(),
	);
	for (const [prefix, orm] of ORM_MODULE_PREFIXES) {
		const lower = prefix.toLowerCase();
		if (names.some((name) => name === lower || name.startsWith(`${lower}/`))) {
			return orm;
		}
	}
	return null;
}

export function inferDatabaseEngine(facts: GoModuleFacts): string | null {
	const engines = new Set<string>();
	for (const dependency of allDependencies(facts)) {
		for (const [pattern, engine] of ENGINE_MODULE_PATTERNS) {
			if (pattern.test(dependency.name)) {
				engines.add(engine);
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

export function migrationTool(
	facts: GoModuleFacts,
	hasMigrationFiles: boolean,
): string | null {
	if (!hasMigrationFiles) {
		return null;
	}
	const names = allDependencies(facts).map((dependency) =>
		dependency.name.toLowerCase(),
	);
	if (names.some((name) => name.includes("golang-migrate/migrate"))) {
		return "golang-migrate";
	}
	if (names.some((name) => name.includes("pressly/goose"))) {
		return "goose";
	}
	return "sql";
}
