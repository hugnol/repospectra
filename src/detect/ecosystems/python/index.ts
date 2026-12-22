import path from "node:path";
import type {
	AirflowConnection,
	AirflowDag,
	AirflowPlugin,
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
import { extractAirflowFile } from "./airflow/orchestration.ts";
import {
	compareStrings,
	fileBelongsToDir,
	isDeniedBuildPath,
	isDocumentationOrExampleSource,
	isNoiseDirectory,
	isPythonSource,
	isRequirementsFile,
	isTestSource,
	readOptionalText,
	uniqueSorted,
} from "./common.ts";
import {
	buildDatabaseInfo,
	extractSqlAlchemyTables,
	extractSqlMigrationTables,
	isSqlMigration,
	migrationTool,
} from "./database.ts";
import { detectEnv } from "./env.ts";
import {
	detectFrameworks,
	detectRuntime,
	inferDatabaseEngine,
	inferOrm,
} from "./frameworks.ts";
import {
	normalizePackageName,
	type PythonProjectFacts,
	parsePython,
} from "./manifest.ts";
import {
	buildPythonMountResolver,
	type PythonMountResolver,
} from "./mounts.ts";
import { scanRoutes } from "./routes.ts";

/**
 * Python ecosystem detector.
 *
 * `pyproject.toml` (PEP 621 / Poetry / uv workspaces), `requirements*.txt`,
 * `.python-version`, and Python sources supply components, dependencies,
 * workspace edges, entrypoints, frameworks, runtime versions, FastAPI/Flask
 * routes, environment names, and SQLAlchemy/Alembic table facts. Code is never
 * imported or executed.
 */

const ROUTE_LIMIT = 200;
const MAIN_BASENAMES = new Set([
	"main.py",
	"app.py",
	"__main__.py",
	"manage.py",
	"wsgi.py",
	"asgi.py",
]);

interface ScanAggregate {
	routes: Route[];
	entityTables: Table[];
	sqlTables: Table[];
	hasSqlMigrations: boolean;
	routeLimitWarned: boolean;
	airflowDags: AirflowDag[];
	airflowPlugins: AirflowPlugin[];
	airflowConnections: AirflowConnection[];
	airflowEntrypoints: string[];
}

function createAggregate(): ScanAggregate {
	return {
		routes: [],
		entityTables: [],
		sqlTables: [],
		hasSqlMigrations: false,
		routeLimitWarned: false,
		airflowDags: [],
		airflowPlugins: [],
		airflowConnections: [],
		airflowEntrypoints: [],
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

function hasPythonFilesUnder(files: readonly string[], dir: string): boolean {
	return files.some(
		(relativePath) =>
			fileBelongsToDir(relativePath, dir) &&
			isPythonSource(relativePath) &&
			!isTestSource(relativePath),
	);
}

function classifyKind(
	dir: string,
	facts: PythonProjectFacts,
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
	if (facts.hasProject) {
		return "library";
	}
	if (facts.isSynthesized || hasPythonFilesUnder(files, dir)) {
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

export async function detectPython(
	context: DetectorContext,
): Promise<DetectionResult> {
	const parsed = await parsePython(context);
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

	const pythonSources = context.files.paths
		.filter(
			(relativePath) =>
				isPythonSource(relativePath) &&
				!isTestSource(relativePath) &&
				!isDocumentationOrExampleSource(relativePath) &&
				!isNoiseDirectory(relativePath) &&
				!isDeniedBuildPath(relativePath),
		)
		.sort(compareStrings);

	const mainEntrypointsByOwner = new Map<string, string[]>();
	for (const relativePath of pythonSources) {
		const owner = ownerOf(relativePath);
		if (owner === null) {
			continue;
		}
		const basename = path.posix.basename(relativePath);
		if (!MAIN_BASENAMES.has(basename)) {
			continue;
		}
		let bucket = mainEntrypointsByOwner.get(owner);
		if (bucket === undefined) {
			bucket = [];
			mainEntrypointsByOwner.set(owner, bucket);
		}
		bucket.push(relativePath);
	}

	const sourceTexts = new Map<string, string>();
	if (
		context.detectors.routes ||
		context.detectors.database ||
		context.detectors.airflow
	) {
		for (const relativePath of pythonSources) {
			const text = await readOptionalText(context, relativePath, {
				warnOnBinary: true,
			});
			if (text !== null) {
				sourceTexts.set(relativePath, text);
			}
		}
	}
	const mountResolvers = new Map<string, PythonMountResolver>();
	if (context.detectors.routes) {
		for (const dir of dirs) {
			const ownedFiles = new Map<string, string>();
			for (const [relativePath, text] of sourceTexts) {
				if (ownerOf(relativePath) === dir) {
					ownedFiles.set(relativePath, text);
				}
			}
			if (ownedFiles.size > 0) {
				mountResolvers.set(dir, buildPythonMountResolver(ownedFiles, dir));
			}
		}
	}

	for (const [relativePath, text] of sourceTexts) {
		const owner = ownerOf(relativePath);
		if (owner === null) {
			continue;
		}
		const aggregate = aggregates.get(owner) ?? createAggregate();
		if (context.detectors.routes) {
			const resolver = mountResolvers.get(owner);
			const routes =
				resolver === undefined
					? scanRoutes(relativePath, text)
					: scanRoutes(relativePath, text, {
							mountPrefixesFor: (receiver: string) =>
								resolver.prefixesFor(relativePath, receiver),
						});
			if (routes.length > 0 && !routeCapReached(aggregate, owner, context)) {
				const remaining = ROUTE_LIMIT - aggregate.routes.length;
				aggregate.routes.push(...routes.slice(0, remaining));
				if (routes.length >= remaining) {
					routeCapReached(aggregate, owner, context);
				}
			}
		}
		if (context.detectors.database) {
			aggregate.entityTables.push(
				...extractSqlAlchemyTables(relativePath, text),
			);
		}
		if (context.detectors.airflow) {
			const extraction = extractAirflowFile(relativePath, text, context.redact);
			if (extraction.airflow !== null) {
				aggregate.airflowDags.push(...extraction.airflow.dags);
				aggregate.airflowPlugins.push(...extraction.airflow.plugins);
				aggregate.airflowConnections.push(...extraction.airflow.connections);
			}
			if (extraction.dagEntrypoint) {
				aggregate.airflowEntrypoints.push(relativePath);
			}
		}
	}

	if (context.detectors.database) {
		const migrationPaths = context.files.paths
			.filter(
				(relativePath) =>
					isSqlMigration(relativePath) &&
					!isTestSource(relativePath) &&
					!isDocumentationOrExampleSource(relativePath) &&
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
			aggregate.hasSqlMigrations = true;
			aggregate.sqlTables.push(
				...extractSqlMigrationTables(relativePath, text),
			);
		}
	}

	const alembicOwners = new Set<string>();
	for (const dir of dirs) {
		const facts = factsByDir.get(dir);
		if (facts === undefined) {
			continue;
		}
		if (
			[...facts.dependencies.runtime, ...facts.dependencies.dev].some(
				(dep) => normalizePackageName(dep.name) === "alembic",
			)
		) {
			alembicOwners.add(dir);
		}
	}
	for (const relativePath of context.files.paths) {
		if (
			isNoiseDirectory(relativePath) ||
			isDeniedBuildPath(relativePath) ||
			isDocumentationOrExampleSource(relativePath)
		) {
			continue;
		}
		const basename = path.posix.basename(relativePath).toLowerCase();
		const segments = relativePath
			.split("/")
			.slice(0, -1)
			.map((segment) => segment.toLowerCase());
		if (basename !== "alembic.ini" && !segments.includes("alembic")) {
			continue;
		}
		const owner = ownerOf(relativePath);
		if (owner !== null) {
			alembicOwners.add(owner);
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
		const entrypoints = uniqueSorted([
			...facts.entrypointCandidates,
			...(mainEntrypointsByOwner.get(dir) ?? []),
			...aggregate.airflowEntrypoints,
		]).filter((relativePath) => !isTestSource(relativePath));
		const frameworks = detectFrameworks(
			facts,
			context.detectors.airflow,
			aggregate.airflowDags.length > 0 ||
				aggregate.airflowPlugins.length > 0 ||
				aggregate.airflowConnections.length > 0,
		);
		const runtime = detectRuntime(facts);
		const fallbackName =
			dir === "."
				? path.basename(context.root) || "root"
				: path.posix.basename(dir);
		const baseOrm = inferOrm(facts);
		const orm =
			aggregate.entityTables.length > 0 ? (baseOrm ?? "sqlalchemy") : baseOrm;
		const database = context.detectors.database
			? buildDatabaseInfo({
					engine: inferDatabaseEngine(facts),
					orm,
					migrations: migrationTool(
						alembicOwners.has(dir),
						aggregate.hasSqlMigrations,
					),
					tables: [...aggregate.entityTables, ...aggregate.sqlTables],
				})
			: null;
		components.push({
			id: dir,
			name: facts.name ?? fallbackName,
			path: dir,
			kind: classifyKind(dir, facts, entrypoints, dirs, context.files.paths),
			ecosystem: "python",
			language: "python",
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
			...(aggregate.airflowDags.length === 0 &&
			aggregate.airflowPlugins.length === 0 &&
			aggregate.airflowConnections.length === 0
				? {}
				: {
						airflow: {
							dags: aggregate.airflowDags,
							plugins: aggregate.airflowPlugins,
							connections: aggregate.airflowConnections,
						},
					}),
		});
	}
	components.sort((left, right) => compareStrings(left.id, right.id));

	const anyPoetry = [...factsByDir.values()].some((facts) => facts.poetry);
	const anyWorkspace = [...factsByDir.values()].some(
		(facts) => facts.isWorkspaceRoot,
	);
	const hasPyproject = [...factsByDir.values()].some(
		(facts) => !facts.isSynthesized,
	);
	const hasRequirements = context.files.paths.some(isRequirementsFile);
	const usesUv = anyWorkspace || context.files.paths.includes("uv.lock");
	const packageManagers: string[] = [];
	if (usesUv) {
		packageManagers.push("uv");
	}
	if (anyPoetry) {
		packageManagers.push("poetry");
	}
	if (packageManagers.length === 0 && (hasPyproject || hasRequirements)) {
		packageManagers.push("pip");
	}
	const rootFacts = factsByDir.get(".");
	const system: DetectionSystemHints = {
		rootPackageName: rootFacts?.name ?? null,
		packageManagers,
		buildSystems: [],
		frameworks: [],
		databases: [],
	};
	return { components, edges, system };
}

export const pythonDetector: EcosystemDetector = {
	id: "python",
	markers: ["pyproject.toml", "requirements.txt", "uv.lock", "poetry.lock"],
	detect: detectPython,
};
