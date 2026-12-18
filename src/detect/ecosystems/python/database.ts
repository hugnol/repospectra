import type { DatabaseInfo, Table } from "../../../manifest/schema.ts";
import { compareStrings, extractSqlTables } from "./common.ts";

/**
 * Python database extractors.
 *
 * Tables come from SQLAlchemy `__tablename__` declarations and SQL migration
 * files under migration/alembic directories (`CREATE TABLE`, comments
 * stripped). Engine/ORM inference is dependency-driven in `frameworks.ts`.
 * Everything is text-based and `basis: "heuristic"`.
 */

const TABLENAME =
	/__tablename__\s*(?::[^=\n]+)?=\s*["']([A-Za-z_][A-Za-z0-9_]*)["']/g;

function lineNumberAt(text: string, index: number): number {
	let line = 1;
	for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
		if (text[cursor] === "\n") {
			line += 1;
		}
	}
	return line;
}

function maskCommentsKeepStrings(text: string): string {
	let out = "";
	let index = 0;
	while (index < text.length) {
		const character = text[index] ?? "";
		if (character === "#") {
			while (index < text.length && text[index] !== "\n") {
				out += " ";
				index += 1;
			}
			continue;
		}
		if (character === '"' || character === "'") {
			const quote = character;
			out += character;
			index += 1;
			while (index < text.length) {
				const current = text[index] ?? "";
				out += current;
				index += 1;
				if (current === "\\" && index < text.length) {
					out += text[index] ?? "";
					index += 1;
					continue;
				}
				if (current === quote || current === "\n") {
					break;
				}
			}
			continue;
		}
		out += character;
		index += 1;
	}
	return out;
}

export function extractSqlAlchemyTables(
	relativePath: string,
	text: string,
): Table[] {
	const masked = maskCommentsKeepStrings(text);
	const tables: Table[] = [];
	const seen = new Set<string>();
	for (const match of masked.matchAll(TABLENAME)) {
		const name = match[1];
		if (name === undefined || seen.has(name)) {
			continue;
		}
		seen.add(name);
		tables.push({
			name,
			source: `${relativePath}:${lineNumberAt(masked, match.index ?? 0)}`,
			basis: "heuristic",
		});
	}
	return tables.sort(
		(left, right) =>
			compareStrings(left.name, right.name) ||
			compareStrings(left.source ?? "", right.source ?? ""),
	);
}

export function isSqlMigration(relativePath: string): boolean {
	if (!relativePath.toLowerCase().endsWith(".sql")) {
		return false;
	}
	return relativePath
		.split("/")
		.slice(0, -1)
		.some((segment) => {
			const lower = segment.toLowerCase();
			return (
				lower === "migrations" ||
				lower === "migration" ||
				lower === "alembic" ||
				lower === "versions"
			);
		});
}

export function extractSqlMigrationTables(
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

export function migrationTool(
	hasAlembic: boolean,
	hasSqlMigrations: boolean,
): string | null {
	if (hasAlembic) {
		return "alembic";
	}
	if (hasSqlMigrations) {
		return "sql";
	}
	return null;
}
