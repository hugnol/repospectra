import path from "node:path";
import type {
	Component,
	ComponentKind,
	Dependency,
	EnvVar,
	GraphEdge,
	Route,
	Table,
} from "../../../manifest/schema.ts";
import type { FileIndex } from "../../files.ts";
import { createOwnership } from "../../ownership.ts";
import type {
	DetectionResult,
	DetectionSystemHints,
	DetectorContext,
	EcosystemDetector,
} from "../../registry.ts";
import { type CrateFacts, parseCargo } from "./cargo.ts";
import {
	compareStrings,
	extractSqlTables,
	fileBelongsToDir,
	isBuildNoiseDirectory,
	isDeniedBuildPath,
	isRustSource,
	isTestOrBenchSource,
	isTestSource,
	readOptionalText,
	uniqueSorted,
} from "./common.ts";
import {
	buildDatabaseInfo,
	extractDieselTables,
	isMigrationSql,
	migrationTool,
} from "./database.ts";
import { detectEnv } from "./env.ts";
import {
	detectFrameworks,
	detectRuntime,
	inferDatabaseEngine,
	inferOrm,
} from "./frameworks.ts";
import { scanRoutes } from "./routes.ts";

/**
 * Rust/Cargo ecosystem detector.
 *
 * Cargo manifests and workspaces supply components, dependencies, internal
 * workspace edges, entrypoints, frameworks, and runtime versions. Source
 * scanning adds axum/actix-web/Rocket routes, static environment names, and
 * Diesel/sqlx table information. Everything is text-derived; Cargo is never
 * executed.
 */

const ROUTE_LIMIT = 200;

interface ScanAggregate {
	routes: Route[];
	tables: Table[];
	hasMigrationFiles: boolean;
	routeLimitWarned: boolean;
}

function createAggregate(): ScanAggregate {
	return {
		routes: [],
		tables: [],
		hasMigrationFiles: false,
		routeLimitWarned: false,
	};
}

function sortDependencies(items: readonly Dependency[]): Dependency[] {
	return [...items]
		.map((item) => ({ ...item }))
		.sort((left, right) => compareStrings(left.name, right.name));
}

function hasChildComponents(dir: string, dirs: readonly string[]): boolean {
	return dirs.some(
		(other) =>
			other !== dir &&
			(dir === "." ? true : other.startsWith(`${dir}/`)) &&
			fileBelongsToDir(other, dir),
	);
}

function hasRustFilesUnder(files: FileIndex, dir: string): boolean {
	return files.paths.some(
		(relativePath) =>
			fileBelongsToDir(relativePath, dir) &&
			isRustSource(relativePath) &&
			!isTestSource(relativePath),
	);
}

function classifyKind(
	dir: string,
	facts: CrateFacts,
	entrypoints: readonly string[],
	allDirs: readonly string[],
	files: FileIndex,
): ComponentKind {
	if (entrypoints.length > 0) {
		return "application";
	}
	if (facts.isWorkspaceRoot) {
		return "workspace-root";
	}
	if (facts.isSynthesized && hasChildComponents(dir, allDirs)) {
		return "workspace-root";
	}
	if (facts.hasPackage) {
		return "library";
	}
	if (facts.isSynthesized || hasRustFilesUnder(files, dir)) {
		return hasChildComponents(dir, allDirs) ? "workspace-root" : "library";
	}
	return "unknown";
}

function routeCapReached(
	aggregate: ScanAggregate,
	owner: string,
	context: DetectorContext,
): boolean {
	if (aggregate.routes.length < ROUTE_LIMIT) {
		return false;
	}
	if (!aggregate.routeLimitWarned) {
		aggregate.routeLimitWarned = true;
		context.warn(
			`route limit (${ROUTE_LIMIT}) reached for component "${owner}"; extra routes skipped`,
		);
	}
	return true;
}

export async function detectRust(
	context: DetectorContext,
): Promise<DetectionResult> {
	const parsed = await parseCargo(context);
	const factsByDir = parsed.factsByDir;
	if (factsByDir.size === 0) {
		return { components: [], edges: [] };
	}
	const edges: GraphEdge[] = [...parsed.edges];
	const dirs = [...factsByDir.keys()].sort(compareStrings);
	const ownerOf = createOwnership(dirs);
	const aggregates = new Map<string, ScanAggregate>();
	for (const dir of dirs) {
		aggregates.set(dir, createAggregate());
	}

	const rustSources = context.files.paths
		.filter(
			(relativePath) =>
				isRustSource(relativePath) &&
				!isTestSource(relativePath) &&
				!isBuildNoiseDirectory(relativePath) &&
				!isDeniedBuildPath(relativePath),
		)
		.sort(compareStrings);

	for (const relativePath of rustSources) {
		if (!context.detectors.routes && !context.detectors.database) {
			break;
		}
		const owner = ownerOf(relativePath);
		if (owner === null) {
			continue;
		}
		const text = await readOptionalText(context, relativePath, {
			warnOnBinary: true,
		});
		if (text === null) {
			continue;
		}
		const aggregate = aggregates.get(owner) ?? createAggregate();
		if (context.detectors.routes) {
			const routes = scanRoutes(relativePath, text);
			if (routes.length > 0 && !routeCapReached(aggregate, owner, context)) {
				const remaining = ROUTE_LIMIT - aggregate.routes.length;
				aggregate.routes.push(...routes.slice(0, remaining));
				if (routes.length >= remaining) {
					routeCapReached(aggregate, owner, context);
				}
			}
		}
		if (context.detectors.database) {
			aggregate.tables.push(...extractDieselTables(relativePath, text));
		}
	}

	if (context.detectors.database) {
		const migrationPaths = context.files.paths
			.filter(
				(relativePath) =>
					isMigrationSql(relativePath) &&
					!isTestOrBenchSource(relativePath) &&
					!isBuildNoiseDirectory(relativePath) &&
					!isDeniedBuildPath(relativePath),
			)
			.sort(compareStrings);
		for (const relativePath of migrationPaths) {
			const owner = ownerOf(relativePath);
			if (owner === null) {
				continue;
			}
			const text = await readOptionalText(context, relativePath, {
				warnOnBinary: true,
			});
			if (text === null) {
				continue;
			}
			const aggregate = aggregates.get(owner) ?? createAggregate();
			aggregate.hasMigrationFiles = true;
			aggregate.tables.push(...extractSqlTables(relativePath, text));
		}
	}

	const envByComponent = context.detectors.config
		? await detectEnv(
				context,
				dirs.map((dir) => ({ id: dir, dir })),
			)
		: new Map<string, EnvVar[]>();

	const components: Component[] = [];
	for (const dir of dirs) {
		const facts = factsByDir.get(dir);
		if (facts === undefined) {
			continue;
		}
		const aggregate = aggregates.get(dir) ?? createAggregate();
		const entrypoints = facts.entrypointCandidates.filter(
			(relativePath) => !isTestSource(relativePath),
		);
		const frameworks = detectFrameworks(facts);
		const runtime = detectRuntime(facts);
		const fallbackName =
			dir === "."
				? path.basename(context.root) || "root"
				: path.posix.basename(dir);
		const baseOrm = inferOrm(facts);
		const dieselTables = aggregate.tables.filter(
			(table) => table.source?.toLowerCase().endsWith(".rs") === true,
		);
		const orm = baseOrm ?? (dieselTables.length > 0 ? "diesel" : null);
		const database = context.detectors.database
			? buildDatabaseInfo({
					engine: inferDatabaseEngine(facts),
					orm,
					migrations: migrationTool(orm, aggregate.hasMigrationFiles),
					tables: aggregate.tables,
				})
			: null;
		components.push({
			id: dir,
			name: facts.packageName ?? fallbackName,
			path: dir,
			kind: classifyKind(dir, facts, entrypoints, dirs, context.files),
			ecosystem: "rust",
			language: "rust",
			...(runtime === null ? {} : { runtime }),
			entrypoints: uniqueSorted(entrypoints),
			scripts: {},
			dependencies: {
				runtime: sortDependencies(facts.dependencies.runtime),
				dev: sortDependencies(facts.dependencies.dev),
				internal: sortDependencies(facts.dependencies.internal),
			},
			frameworks,
			env: envByComponent.get(dir) ?? [],
			config: { keys: [], profiles: [], basePath: null },
			routes: aggregate.routes,
			database,
			docs: { readme: null, files: [] },
		});
	}
	components.sort((left, right) => compareStrings(left.id, right.id));

	const hasCargoManifest = [...factsByDir.values()].some(
		(facts) => !facts.isSynthesized,
	);
	const rootFacts = factsByDir.get(".");
	const system: DetectionSystemHints = {
		rootPackageName: rootFacts?.packageName ?? null,
		packageManagers: hasCargoManifest ? ["cargo"] : [],
		buildSystems: hasCargoManifest ? ["cargo"] : [],
		frameworks: [],
		databases: [],
	};
	return { components, edges, system };
}

export const rustDetector: EcosystemDetector = {
	id: "rust",
	markers: ["Cargo.toml", "Cargo.lock", "rust-toolchain.toml"],
	detect: detectRust,
};
