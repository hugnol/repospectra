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
import { createOwnership } from "../../ownership.ts";
import type {
	DetectionResult,
	DetectionSystemHints,
	DetectorContext,
	EcosystemDetector,
} from "../../registry.ts";
import {
	compareStrings,
	fileBelongsToDir,
	isDeniedBuildPath,
	isGoSource,
	isNoiseDirectory,
	isTestSource,
	readOptionalText,
	uniqueSorted,
} from "./common.ts";
import {
	buildDatabaseInfo,
	extractMigrationTables,
	isMigrationSql,
} from "./database.ts";
import { detectEnv } from "./env.ts";
import {
	detectFrameworks,
	detectRuntime,
	inferDatabaseEngine,
	inferOrm,
	migrationTool,
} from "./frameworks.ts";
import { type GoModuleFacts, parseGo } from "./manifest.ts";
import { maskGoComments, scanRoutes } from "./routes.ts";

/**
 * Go ecosystem detector.
 *
 * `go.mod` / `go.work` parsing supplies modules, dependencies, replacements,
 * workspace edges, and Go runtime versions. Go source scanning adds gin/echo/
 * chi/fiber/gorilla/net/http routes, static env names, and `main` entrypoints;
 * SQL migration files supply `CREATE TABLE` facts. No commands or network
 * access are used.
 */

const ROUTE_LIMIT = 200;

interface ScanAggregate {
	routes: Route[];
	tables: Table[];
	entrypoints: Set<string>;
	hasMigrationFiles: boolean;
	routeLimitWarned: boolean;
}

function createAggregate(): ScanAggregate {
	return {
		routes: [],
		tables: [],
		entrypoints: new Set(),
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

function hasGoFilesUnder(files: readonly string[], dir: string): boolean {
	return files.some(
		(relativePath) =>
			fileBelongsToDir(relativePath, dir) &&
			isGoSource(relativePath) &&
			!isNoiseDirectory(relativePath) &&
			!isTestSource(relativePath),
	);
}

function classifyKind(
	dir: string,
	facts: GoModuleFacts,
	entrypoints: readonly string[],
	allDirs: readonly string[],
	files: readonly string[],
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
	if (facts.hasGoMod) {
		return "library";
	}
	if (facts.isSynthesized || hasGoFilesUnder(files, dir)) {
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

function isMainFile(masked: string): boolean {
	const packageMain = /(?:^|\n)\s*package\s+main\b/.test(masked);
	const funcMain = /(?:^|\n)\s*func\s+main\s*\(/.test(masked);
	return packageMain && funcMain;
}

export async function detectGo(
	context: DetectorContext,
): Promise<DetectionResult> {
	const parsed = await parseGo(context);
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

	const goSources = context.files.paths
		.filter(
			(relativePath) =>
				isGoSource(relativePath) &&
				!isTestSource(relativePath) &&
				!isNoiseDirectory(relativePath) &&
				!isDeniedBuildPath(relativePath),
		)
		.sort(compareStrings);

	for (const relativePath of goSources) {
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
		const masked = maskGoComments(text);
		if (isMainFile(masked)) {
			aggregate.entrypoints.add(relativePath);
		}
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
	}

	if (context.detectors.database) {
		const migrationPaths = context.files.paths
			.filter(
				(relativePath) =>
					isMigrationSql(relativePath) &&
					!isTestSource(relativePath) &&
					!isNoiseDirectory(relativePath) &&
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
			aggregate.tables.push(...extractMigrationTables(relativePath, text));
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
		const entrypoints = uniqueSorted([...aggregate.entrypoints]);
		const frameworks = detectFrameworks(facts);
		const runtime = detectRuntime(facts);
		const fallbackName =
			dir === "."
				? path.basename(context.root) || "root"
				: path.posix.basename(dir);
		const database = context.detectors.database
			? buildDatabaseInfo({
					engine: inferDatabaseEngine(facts),
					orm: inferOrm(facts),
					migrations: migrationTool(facts, aggregate.hasMigrationFiles),
					tables: aggregate.tables,
				})
			: null;
		components.push({
			id: dir,
			name: facts.modulePath ?? fallbackName,
			path: dir,
			kind: classifyKind(dir, facts, entrypoints, dirs, context.files.paths),
			ecosystem: "go",
			language: "go",
			...(runtime === null ? {} : { runtime }),
			entrypoints,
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

	const rootFacts = factsByDir.get(".");
	const hasGoBuild = parsed.hasGoMod || parsed.hasGoWork;
	const system: DetectionSystemHints = {
		rootPackageName: rootFacts?.modulePath ?? null,
		packageManagers: hasGoBuild ? ["go"] : [],
		buildSystems: hasGoBuild ? ["go"] : [],
		frameworks: [],
		databases: [],
	};
	return { components, edges, system };
}

export const goDetector: EcosystemDetector = {
	id: "go",
	markers: ["go.mod", "go.work"],
	detect: detectGo,
};
