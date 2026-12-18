import type { DatabaseInfo, Table } from "../../../manifest/schema.ts";
import { extractSqlTables } from "./common.ts";

/**
 * Go database table extraction from SQL migration files (`CREATE TABLE`,
 * comments stripped). Engine/ORM inference is dependency-driven in
 * `frameworks.ts`; no database is contacted.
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
			return (
				lower === "migration" || lower === "migrations" || lower === "migrate"
			);
		});
}

export function extractMigrationTables(
	relativePath: string,
	text: string,
): Table[] {
	return extractSqlTables(relativePath, text);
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
