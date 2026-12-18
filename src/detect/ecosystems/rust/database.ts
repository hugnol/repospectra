import type { DatabaseInfo, Table } from "../../../manifest/schema.ts";
import { compareStrings } from "./common.ts";

/**
 * Rust database extractors.
 *
 * Engine/ORM inference lives in `frameworks.ts` and is dependency-driven. This
 * module extracts tables from SQL migrations (`CREATE TABLE`, comments
 * stripped) and Diesel `table!` schema macros. Everything is text-based and
 * `basis: "heuristic"`; no database is contacted.
 */

export function isMigrationSql(relativePath: string): boolean {
	if (!relativePath.toLowerCase().endsWith(".sql")) {
		return false;
	}
	return relativePath
		.split("/")
		.slice(0, -1)
		.some((segment) => {
			const lower = segment.toLowerCase();
			return lower === "migration" || lower === "migrations";
		});
}

const DIESEL_TABLE =
	/\btable!\s*\{\s*(?:[A-Za-z_][\w]*\s*\.\s*)?([A-Za-z_][\w]*)\s*(?:\(|\{)/g;

export function isDieselSchemaFile(
	relativePath: string,
	text: string,
): boolean {
	return (
		/\btable!\s*\{/.test(text) &&
		(relativePath.toLowerCase().endsWith("schema.rs") ||
			relativePath.toLowerCase().includes("/schema/"))
	);
}

export function extractDieselTables(
	relativePath: string,
	text: string,
): Table[] {
	if (!isDieselSchemaFile(relativePath, text)) {
		return [];
	}
	const names = new Set<string>();
	for (const match of text.matchAll(DIESEL_TABLE)) {
		const name = match[1];
		if (name !== undefined && /^[A-Za-z_][\w]*$/.test(name)) {
			names.add(name);
		}
	}
	return [...names].sort(compareStrings).map((name) => ({
		name,
		source: relativePath,
		basis: "heuristic" as const,
	}));
}

export interface DatabaseSignals {
	engine: string | null;
	orm: string | null;
	migrations: string | null;
	tables: Table[];
}

export function buildDatabaseInfo(
	signals: DatabaseSignals,
): DatabaseInfo | null {
	const { engine, orm, migrations, tables } = signals;
	if (
		engine === null &&
		orm === null &&
		migrations === null &&
		tables.length === 0
	) {
		return null;
	}
	return { engine, orm, migrations, tables };
}

export function migrationTool(
	orm: string | null,
	hasMigrationFiles: boolean,
): string | null {
	if (!hasMigrationFiles) {
		return null;
	}
	if (orm === "sqlx" || orm === "diesel" || orm === "sea-orm") {
		return orm;
	}
	return "sql";
}
