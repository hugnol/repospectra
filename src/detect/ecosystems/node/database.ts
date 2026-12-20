import type { DatabaseInfo, Table } from "../../../manifest/schema.ts";
import { isDeniedPath } from "../../../util/deny.ts";
import { FileTooLargeError } from "../../files.ts";
import { compareStrings, createOwnership, joinPath } from "../../ownership.ts";
import type { DetectorContext } from "../../registry.ts";
import { isNodeNonProductSource } from "./common.ts";
import { type PackageJson, packageDependencyNames } from "./package-json.ts";

/**
 * Node database extractor.
 *
 * Inference is dependency-driven:
 * - ORM: drizzle, prisma, typeorm, sequelize, knex, kysely, mongoose, mikro-orm
 * - engine: postgresql, mysql, sqlite, mongodb, mssql, redis
 *
 * Tables come from Drizzle table helpers, Prisma `model` blocks, and
 * `CREATE TABLE` statements in migration-ish `.sql` files. All tables are
 * `basis: "heuristic"` because they are extracted from source by pattern
 * matching (Prisma's schema is structured but still source-derived). Tables are
 * deduped by name (lexicographically smallest source wins) and sorted by name
 * then source.
 */

export interface DatabaseComponent {
	id: string;
	dir: string;
	pkg: PackageJson | null;
}

const ORM_BY_DEPENDENCY = new Map<string, string>([
	["drizzle-orm", "drizzle"],
	["@prisma/client", "prisma"],
	["prisma", "prisma"],
	["typeorm", "typeorm"],
	["sequelize", "sequelize"],
	["knex", "knex"],
	["kysely", "kysely"],
	["mongoose", "mongoose"],
	["@mikro-orm/core", "mikro-orm"],
	["mikro-orm", "mikro-orm"],
]);

const ENGINE_BY_DEPENDENCY = new Map<string, string>([
	["pg", "postgresql"],
	["postgres", "postgresql"],
	["postgres.js", "postgresql"],
	["mysql2", "mysql"],
	["mysql", "mysql"],
	["better-sqlite3", "sqlite"],
	["sqlite3", "sqlite"],
	["libsql", "sqlite"],
	["@libsql/client", "sqlite"],
	["mongodb", "mongodb"],
	["mongoose", "mongodb"],
	["mssql", "mssql"],
	["tedious", "mssql"],
	["redis", "redis"],
	["ioredis", "redis"],
]);

const DRIZZLE_HELPER_ENGINE = new Map<string, string>([
	["sqliteTable", "sqlite"],
	["libsqlTable", "sqlite"],
	["pgTable", "postgresql"],
	["mysqlTable", "mysql"],
	["mssqlTable", "mssql"],
	["singlestoreTable", "mysql"],
	["duckdbTable", "duckdb"],
]);

const PRISMA_PROVIDER_ENGINE = new Map<string, string>([
	["postgresql", "postgresql"],
	["postgres", "postgresql"],
	["cockroachdb", "postgresql"],
	["mysql", "mysql"],
	["sqlite", "sqlite"],
	["sqlserver", "mssql"],
	["mongodb", "mongodb"],
]);

const MIGRATION_DIRECTORY_SEGMENTS = new Set([
	"migrations",
	"migration",
	"drizzle",
	"sql",
	"db",
]);

const SOURCE_EXTENSIONS = new Set([
	".ts",
	".tsx",
	".mts",
	".cts",
	".js",
	".jsx",
	".mjs",
	".cjs",
]);

const DRIZZLE_TABLE =
	/\b(sqliteTable|libsqlTable|pgTable|mysqlTable|mssqlTable|singlestoreTable|duckdbTable)\s*\(\s*["'`]([A-Za-z0-9_]+)["'`]/g;

const PRISMA_DATASOURCE = /datasource\s+[A-Za-z_][\w]*\s*\{([^}]*)\}/g;
const PRISMA_PROVIDER = /provider\s*=\s*["']([^"']+)["']/;
const PRISMA_MODEL = /model\s+([A-Za-z_][\w]*)\s*\{([^}]*)\}/g;
const PRISMA_MAP = /@@map\s*\(\s*["']([^"']+)["']\s*\)/;

const CREATE_TABLE =
	/\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:(?:"[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][\w$]*)\s*\.\s*)?(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][\w$]*))/gi;

const DRIZZLE_CONFIG_FILES = [
	"drizzle.config.ts",
	"drizzle.config.js",
	"drizzle.config.mjs",
	"drizzle.config.mts",
	"drizzle.config.cjs",
];

function extensionOf(relativePath: string): string {
	const dot = relativePath.lastIndexOf(".");
	return dot === -1 ? "" : relativePath.slice(dot);
}

function basenameOf(relativePath: string): string {
	const slash = relativePath.lastIndexOf("/");
	return slash === -1 ? relativePath : relativePath.slice(slash + 1);
}

async function safeRead(
	context: DetectorContext,
	relativePath: string,
): Promise<string | null> {
	try {
		return await context.read(relativePath);
	} catch (error) {
		if (error instanceof FileTooLargeError) {
			return null;
		}
		throw error;
	}
}

function stripSqlComments(text: string): string {
	return text.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

function stripPrismaComments(text: string): string {
	return text.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

function isMigrationSqlPath(relativePath: string): boolean {
	const segments = relativePath.split("/");
	return segments
		.slice(0, -1)
		.some((segment) => MIGRATION_DIRECTORY_SEGMENTS.has(segment.toLowerCase()));
}

function inferDependency(
	names: ReadonlySet<string>,
	mapping: ReadonlyMap<string, string>,
): string | null {
	const matches = [...names]
		.filter((name) => mapping.has(name))
		.sort(compareStrings);
	const first = matches[0];
	return first === undefined ? null : (mapping.get(first) ?? null);
}

interface TableScan {
	tables: Table[];
	engines: Set<string>;
	sqlMigrationFound: boolean;
	prismaProvider: string | null;
}

async function scanComponentFiles(
	context: DetectorContext,
	ownedPaths: readonly string[],
): Promise<TableScan> {
	const tables: Table[] = [];
	const engines = new Set<string>();
	let sqlMigrationFound = false;
	let prismaProvider: string | null = null;

	for (const relativePath of ownedPaths) {
		if (isDeniedPath(relativePath) || isNodeNonProductSource(relativePath)) {
			continue;
		}
		const extension = extensionOf(relativePath);
		const basename = basenameOf(relativePath);

		if (SOURCE_EXTENSIONS.has(extension)) {
			const text = await safeRead(context, relativePath);
			if (text === null) {
				continue;
			}
			for (const match of text.matchAll(DRIZZLE_TABLE)) {
				const helper = match[1];
				const name = match[2];
				if (helper === undefined || name === undefined) {
					continue;
				}
				const engine = DRIZZLE_HELPER_ENGINE.get(helper);
				if (engine !== undefined) {
					engines.add(engine);
				}
				tables.push({ name, source: relativePath, basis: "heuristic" });
			}
			continue;
		}

		if (basename === "schema.prisma") {
			const text = await safeRead(context, relativePath);
			if (text === null) {
				continue;
			}
			const cleaned = stripPrismaComments(text);
			for (const match of cleaned.matchAll(PRISMA_DATASOURCE)) {
				const body = match[1] ?? "";
				const provider = PRISMA_PROVIDER.exec(body)?.[1];
				if (provider !== undefined && prismaProvider === null) {
					prismaProvider =
						PRISMA_PROVIDER_ENGINE.get(provider.toLowerCase()) ?? provider;
				}
			}
			for (const match of cleaned.matchAll(PRISMA_MODEL)) {
				const modelName = match[1];
				const body = match[2] ?? "";
				if (modelName === undefined) {
					continue;
				}
				const mapped = PRISMA_MAP.exec(body)?.[1] ?? modelName;
				tables.push({
					name: mapped,
					source: relativePath,
					basis: "heuristic",
				});
			}
			continue;
		}

		if (extension === ".sql" && isMigrationSqlPath(relativePath)) {
			const text = await safeRead(context, relativePath);
			if (text === null) {
				continue;
			}
			const cleaned = stripSqlComments(text);
			let found = false;
			for (const match of cleaned.matchAll(CREATE_TABLE)) {
				const name = match[1] ?? match[2] ?? match[3] ?? match[4];
				if (name === undefined || name.length === 0) {
					continue;
				}
				found = true;
				tables.push({ name, source: relativePath, basis: "heuristic" });
			}
			if (found) {
				sqlMigrationFound = true;
			}
		}
	}

	return { tables, engines, sqlMigrationFound, prismaProvider };
}

function normalizeTables(tables: readonly Table[]): Table[] {
	const sorted = [...tables].sort(
		(left, right) =>
			compareStrings(left.name, right.name) ||
			compareStrings(left.source ?? "", right.source ?? ""),
	);
	const seen = new Set<string>();
	const unique: Table[] = [];
	for (const table of sorted) {
		if (seen.has(table.name)) {
			continue;
		}
		seen.add(table.name);
		unique.push(table);
	}
	return unique;
}

function inferMigrations(
	context: DetectorContext,
	component: DatabaseComponent,
	orm: string | null,
	scan: TableScan,
	ownedPaths: readonly string[],
): string | null {
	const prefix = component.dir === "." ? "" : `${component.dir}/`;
	const hasPrismaMigrations = ownedPaths.some((path) =>
		path.startsWith(`${prefix}prisma/migrations/`),
	);
	if (hasPrismaMigrations) {
		return "prisma";
	}

	const hasDrizzleConfig = DRIZZLE_CONFIG_FILES.some((file) =>
		context.files.has(joinPath(component.dir, file)),
	);
	const hasDrizzleDirectory = ownedPaths.some((path) =>
		path.startsWith(`${prefix}drizzle/`),
	);
	if (orm === "drizzle" && (hasDrizzleConfig || hasDrizzleDirectory)) {
		return "drizzle";
	}
	if (scan.sqlMigrationFound) {
		return "sql";
	}
	return null;
}

export async function detectDatabase(
	context: DetectorContext,
	components: readonly DatabaseComponent[],
): Promise<Map<string, DatabaseInfo | null>> {
	const owner = createOwnership(components.map((component) => component.dir));
	const ownedByComponent = new Map<string, string[]>();
	for (const component of components) {
		ownedByComponent.set(component.id, []);
	}
	for (const relativePath of context.files.paths) {
		const ownerId = owner(relativePath);
		if (ownerId === null) {
			continue;
		}
		ownedByComponent.get(ownerId)?.push(relativePath);
	}

	const result = new Map<string, DatabaseInfo | null>();

	for (const component of components) {
		const names = packageDependencyNames(component.pkg);
		const orm = inferDependency(names, ORM_BY_DEPENDENCY);
		const driverEngine = inferDependency(names, ENGINE_BY_DEPENDENCY);
		const ownedPaths = (ownedByComponent.get(component.id) ?? []).filter(
			(relativePath) => !isNodeNonProductSource(relativePath),
		);
		const scan = await scanComponentFiles(context, ownedPaths);

		let engine: string | null = null;
		const helperEngine = [...scan.engines].sort(compareStrings)[0];
		if (helperEngine !== undefined) {
			engine = helperEngine;
		} else if (scan.prismaProvider !== null) {
			engine = scan.prismaProvider;
		} else if (orm === "mongoose") {
			engine = "mongodb";
		} else {
			engine = driverEngine;
		}

		const migrations = inferMigrations(
			context,
			component,
			orm,
			scan,
			ownedPaths,
		);
		const tables = normalizeTables(scan.tables);

		if (
			engine === null &&
			orm === null &&
			migrations === null &&
			tables.length === 0
		) {
			result.set(component.id, null);
			continue;
		}

		result.set(component.id, {
			engine,
			orm,
			migrations,
			tables,
		});
	}

	return result;
}
