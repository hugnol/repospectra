import type { DatabaseInfo, Table } from "../../../manifest/schema.ts";

/**
 * Database facts for Java/Spring components. Engine comes only from JDBC driver
 * dependencies, ORM from JPA dependency/entity signals, and migration tables
 * from Flyway SQL files under `src/main/resources/db/migration`. SQL is scanned
 * as text; no database connection or migration execution is attempted.
 */

const FLYWAY_MIGRATION_PATTERN =
	/(?:^|\/)src\/main\/resources\/db\/migration\/(?:.+\/)?[^/]+\.sql$/;

export function isFlywayMigration(relativePath: string): boolean {
	return FLYWAY_MIGRATION_PATTERN.test(relativePath);
}

function stripSqlComments(text: string): string {
	let result = "";
	let index = 0;
	while (index < text.length) {
		const character = text[index];
		const next = text[index + 1];
		if (character === "-" && next === "-") {
			while (index < text.length && text[index] !== "\n") {
				index += 1;
			}
			continue;
		}
		if (character === "/" && next === "*") {
			index += 2;
			while (
				index < text.length &&
				!(text[index] === "*" && text[index + 1] === "/")
			) {
				if (text[index] === "\n" || text[index] === "\r") {
					result += text[index];
				}
				index += 1;
			}
			index += 2;
			continue;
		}
		if (character === "'") {
			result += character;
			index += 1;
			while (index < text.length) {
				const current = text[index] ?? "";
				result += current;
				index += 1;
				if (current === "'" && text[index] === "'") {
					// Escaped quote inside SQL string.
					result += "'";
					index += 1;
					continue;
				}
				if (current === "'") {
					break;
				}
			}
			continue;
		}
		result += character;
		index += 1;
	}
	return result;
}

function normalizeSqlIdentifier(raw: string): string | null {
	let identifier = raw.trim();
	const dot = identifier.lastIndexOf(".");
	if (dot !== -1) {
		identifier = identifier.slice(dot + 1).trim();
	}
	identifier = identifier.replace(/^[`"[]|[`"\]]$/g, "").trim();
	if (!/^[A-Za-z_][\w$]*$/.test(identifier)) {
		return null;
	}
	return identifier;
}

export function extractCreateTableNames(text: string): string[] {
	const stripped = stripSqlComments(text);
	const names = new Set<string>();
	const pattern =
		/\bCREATE\s+(?:TEMPORARY\s+|TEMP\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:[`"[]?[A-Za-z_][\w$]*[`"\]]?\s*\.\s*)?[`"[]?[A-Za-z_][\w$]*[`"\]]?)/gi;
	for (const match of stripped.matchAll(pattern)) {
		const raw = match[1];
		if (raw === undefined) {
			continue;
		}
		const name = normalizeSqlIdentifier(raw);
		if (name !== null) {
			names.add(name);
		}
	}
	return [...names];
}

export function extractFlywayTables(
	relativePath: string,
	text: string,
): Table[] {
	return extractCreateTableNames(text).map((name) => ({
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
