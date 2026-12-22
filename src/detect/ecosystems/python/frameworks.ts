import type {
	Dependency,
	Framework,
	RuntimeInfo,
} from "../../../manifest/schema.ts";
import { compareStrings } from "./common.ts";
import { normalizePackageName, type PythonProjectFacts } from "./manifest.ts";

/**
 * Curated Python framework fingerprints. Names are normalized PyPI package
 * names so every entry is verifiable against declared dependencies. ORMs and
 * database drivers are excluded (reported under `database`).
 */
const FRAMEWORK_PACKAGES = new Set([
	"fastapi",
	"flask",
	"django",
	"starlette",
	"uvicorn",
	"gunicorn",
	"hypercorn",
	"pydantic",
	"celery",
	"pytest",
	"ruff",
	"black",
	"mypy",
]);

const ORM_PACKAGES = new Map<string, string>([
	["sqlalchemy", "sqlalchemy"],
	["sqlmodel", "sqlmodel"],
	["peewee", "peewee"],
	["tortoise-orm", "tortoise"],
	["django", "django"],
]);

const ENGINE_BY_PACKAGE = new Map<string, string>([
	["psycopg", "postgresql"],
	["psycopg2", "postgresql"],
	["psycopg2-binary", "postgresql"],
	["asyncpg", "postgresql"],
	["pymysql", "mysql"],
	["mysqlclient", "mysql"],
	["mysql-connector-python", "mysql"],
	["aiomysql", "mysql"],
	["asyncmy", "mysql"],
	["aiosqlite", "sqlite"],
	["pysqlite3", "sqlite"],
	["pymongo", "mongodb"],
	["motor", "mongodb"],
	["mongoengine", "mongodb"],
	["redis", "redis"],
	["pyodbc", "mssql"],
	["pymssql", "mssql"],
]);

const ENGINE_PRIORITY = [
	"postgresql",
	"mysql",
	"sqlite",
	"mongodb",
	"mssql",
	"redis",
];

function allDependencies(facts: PythonProjectFacts): Dependency[] {
	return [
		...facts.dependencies.runtime,
		...facts.dependencies.dev,
		...facts.dependencies.internal,
	];
}

function isAirflowPackage(name: string): boolean {
	return (
		name === "apache-airflow" || name.startsWith("apache-airflow-providers-")
	);
}

export function detectFrameworks(
	facts: PythonProjectFacts,
	includeAirflow = true,
	hasAirflowFacts = false,
): Framework[] {
	const seen = new Map<
		string,
		{ version: string | null; basis: "declared" | "heuristic" }
	>();
	for (const dependency of allDependencies(facts)) {
		const key = normalizePackageName(dependency.name);
		const matches =
			FRAMEWORK_PACKAGES.has(key) || (includeAirflow && isAirflowPackage(key));
		if (matches && !seen.has(key)) {
			seen.set(key, {
				version: dependency.specifier ?? null,
				basis: "declared",
			});
		}
	}
	if (includeAirflow && hasAirflowFacts && !seen.has("apache-airflow")) {
		seen.set("apache-airflow", { version: null, basis: "heuristic" });
	}
	return [...seen.entries()]
		.sort(([left], [right]) => compareStrings(left, right))
		.map(([name, value]) => ({
			name,
			version: value.version,
			basis: value.basis,
		}));
}

export function detectRuntime(facts: PythonProjectFacts): RuntimeInfo | null {
	const version = facts.pythonVersionFile ?? facts.requiresPython;
	if (version === null) {
		return null;
	}
	return { name: "python", version, basis: "declared" };
}

export function inferOrm(facts: PythonProjectFacts): string | null {
	const matches = allDependencies(facts)
		.map((dependency) => normalizePackageName(dependency.name))
		.filter((name) => ORM_PACKAGES.has(name))
		.sort(compareStrings);
	const first = matches[0];
	return first === undefined ? null : (ORM_PACKAGES.get(first) ?? null);
}

export function inferDatabaseEngine(facts: PythonProjectFacts): string | null {
	const engines = new Set<string>();
	for (const dependency of allDependencies(facts)) {
		const name = normalizePackageName(dependency.name);
		const engine = ENGINE_BY_PACKAGE.get(name);
		if (engine !== undefined) {
			engines.add(engine);
		}
	}
	for (const engine of ENGINE_PRIORITY) {
		if (engines.has(engine)) {
			return engine;
		}
	}
	return null;
}
