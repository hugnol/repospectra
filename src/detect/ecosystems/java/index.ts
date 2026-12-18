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
import type {
	DetectionResult,
	DetectionSystemHints,
	DetectorContext,
	EcosystemDetector,
} from "../../registry.ts";
import {
	compareStrings,
	createBuildFacts,
	isDeniedBuildPath,
	isJvmSource,
	isTestSource,
	type JavaBuildFacts,
	readOptionalText,
	uniqueSorted,
} from "./common.ts";
import {
	type ComponentConfigAccumulator,
	finalizeConfig,
	isSpringConfigFile,
	mergeConfigFile,
	readConfigFile,
} from "./config.ts";
import {
	buildDatabaseInfo,
	extractFlywayTables,
	isFlywayMigration,
} from "./database.ts";
import {
	detectFrameworksFor,
	detectRuntime,
	hasJpaSignals,
	inferDatabaseEngine,
} from "./frameworks.ts";
import { parseGradle } from "./gradle.ts";
import { parseMaven } from "./maven.ts";
import { analyzeSource } from "./source.ts";
import { scanSpringSource } from "./spring.ts";

/**
 * Java/Kotlin Spring ecosystem detector.
 *
 * Maven and Gradle build parsers contribute components, dependencies and
 * workspace-module graph edges. A lightweight Spring source scanner adds
 * entrypoints, controller routes, config keys/profiles, heuristic env names,
 * JPA entity tables and Flyway migration tables. All paths are relative POSIX
 * paths and all ordering is deterministic.
 */

const ROUTE_LIMIT = 200;

interface ScanAggregate {
	entrypoints: Set<string>;
	routes: Route[];
	env: EnvVar[];
	entityTables: Table[];
	flywayTables: Table[];
	hasFlyway: boolean;
	config: ComponentConfigAccumulator;
	routeLimitWarned: boolean;
}

function createAggregate(): ScanAggregate {
	return {
		entrypoints: new Set(),
		routes: [],
		env: [],
		entityTables: [],
		flywayTables: [],
		hasFlyway: false,
		config: { keys: new Set(), profiles: new Set(), basePath: null },
		routeLimitWarned: false,
	};
}

function sortDependenciesByName(items: readonly Dependency[]): Dependency[] {
	return [...items].sort((left, right) =>
		compareStrings(left.name, right.name),
	);
}

function dedupeDependencies(items: readonly Dependency[]): Dependency[] {
	const seen = new Set<string>();
	const result: Dependency[] = [];
	for (const item of items) {
		if (seen.has(item.name)) {
			continue;
		}
		seen.add(item.name);
		result.push({ ...item });
	}
	return result.sort((left, right) => compareStrings(left.name, right.name));
}

function mergeDependencies(
	left: JavaBuildFacts["dependencies"],
	right: JavaBuildFacts["dependencies"],
): JavaBuildFacts["dependencies"] {
	return {
		runtime: dedupeDependencies([...left.runtime, ...right.runtime]),
		dev: dedupeDependencies([...left.dev, ...right.dev]),
		internal: dedupeDependencies([...left.internal, ...right.internal]),
	};
}

function cloneFacts(facts: JavaBuildFacts): JavaBuildFacts {
	return createBuildFacts(facts.dir, {
		name: facts.name,
		groupId: facts.groupId,
		maven: facts.maven,
		gradle: facts.gradle,
		packaging: facts.packaging,
		aggregator: facts.aggregator,
		dependencies: {
			runtime: sortDependenciesByName(facts.dependencies.runtime),
			dev: sortDependenciesByName(facts.dependencies.dev),
			internal: sortDependenciesByName(facts.dependencies.internal),
		},
		springBootVersion: facts.springBootVersion,
		kotlinVersion: facts.kotlinVersion,
		javaVersion: facts.javaVersion,
		hasSpringBootPlugin: facts.hasSpringBootPlugin,
	});
}

function mergeFactsMaps(
	mavenFacts: ReadonlyMap<string, JavaBuildFacts>,
	gradleFacts: ReadonlyMap<string, JavaBuildFacts>,
): Map<string, JavaBuildFacts> {
	const dirs = uniqueSorted([...mavenFacts.keys(), ...gradleFacts.keys()]);
	const merged = new Map<string, JavaBuildFacts>();
	for (const dir of dirs) {
		const maven = mavenFacts.get(dir);
		const gradle = gradleFacts.get(dir);
		if (maven !== undefined && gradle !== undefined) {
			merged.set(
				dir,
				createBuildFacts(dir, {
					name: maven.name ?? gradle.name,
					groupId: maven.groupId ?? gradle.groupId,
					maven: maven.maven,
					gradle: gradle.gradle,
					packaging: maven.packaging ?? gradle.packaging,
					aggregator: maven.aggregator || gradle.aggregator,
					dependencies: mergeDependencies(
						maven.dependencies,
						gradle.dependencies,
					),
					springBootVersion:
						maven.springBootVersion ?? gradle.springBootVersion,
					kotlinVersion: maven.kotlinVersion ?? gradle.kotlinVersion,
					javaVersion: maven.javaVersion ?? gradle.javaVersion,
					hasSpringBootPlugin:
						maven.hasSpringBootPlugin || gradle.hasSpringBootPlugin,
				}),
			);
		} else if (maven !== undefined) {
			merged.set(dir, cloneFacts(maven));
		} else if (gradle !== undefined) {
			merged.set(dir, cloneFacts(gradle));
		}
	}
	return merged;
}

function ownerResolver(
	dirs: readonly string[],
): (relativePath: string) => string | null {
	const ordered = [...dirs].sort(
		(left, right) => right.length - left.length || compareStrings(left, right),
	);
	return (relativePath: string): string | null => {
		for (const dir of ordered) {
			if (dir === ".") {
				return ".";
			}
			if (relativePath === dir || relativePath.startsWith(`${dir}/`)) {
				return dir;
			}
		}
		return null;
	};
}

function fileBelongsToDir(relativePath: string, dir: string): boolean {
	if (dir === ".") {
		return true;
	}
	return relativePath === dir || relativePath.startsWith(`${dir}/`);
}

function countFilesUnder(
	files: readonly string[],
	dir: string,
): { java: number; kotlin: number } {
	let java = 0;
	let kotlin = 0;
	for (const relativePath of files) {
		if (!fileBelongsToDir(relativePath, dir)) {
			continue;
		}
		if (relativePath.endsWith(".java")) {
			java += 1;
		} else if (relativePath.endsWith(".kt")) {
			kotlin += 1;
		}
	}
	return { java, kotlin };
}

function detectLanguage(
	context: DetectorContext,
	dir: string,
	facts: JavaBuildFacts,
): string | null {
	const mainFiles = context.files.paths.filter(
		(relativePath) =>
			fileBelongsToDir(relativePath, dir) && !isTestSource(relativePath),
	);
	let counts = countFilesUnder(mainFiles, ".");
	if (counts.java === 0 && counts.kotlin === 0) {
		counts = countFilesUnder(context.files.paths, dir);
	}
	if (counts.kotlin > 0 && counts.java === 0) {
		return "kotlin";
	}
	if (counts.kotlin > counts.java) {
		return "kotlin";
	}
	if (counts.java > 0) {
		return "java";
	}
	if (facts.kotlinVersion !== null && facts.javaVersion === null) {
		return "kotlin";
	}
	if (facts.maven || facts.gradle) {
		return "java";
	}
	return null;
}

function hasChildComponents(dir: string, dirs: readonly string[]): boolean {
	return dirs.some(
		(other) =>
			other !== dir &&
			(dir === "." || other.startsWith(`${dir}/`)) &&
			(dir === "." ? true : fileBelongsToDir(other, dir)),
	);
}

function classifyKind(
	dir: string,
	facts: JavaBuildFacts,
	aggregate: ScanAggregate,
	synthesizedDirs: ReadonlySet<string>,
	allDirs: readonly string[],
	hasJvmFiles: boolean,
): ComponentKind {
	const hasApplicationSignal =
		aggregate.entrypoints.size > 0 || facts.hasSpringBootPlugin;
	if (hasApplicationSignal) {
		return "application";
	}
	const hasChildren = hasChildComponents(dir, allDirs);
	if (
		facts.aggregator ||
		facts.packaging === "pom" ||
		(synthesizedDirs.has(dir) && hasChildren)
	) {
		return "workspace-root";
	}
	if (facts.maven || facts.gradle) {
		return "library";
	}
	if (hasJvmFiles) {
		return "library";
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

function sortConfigPaths(paths: readonly string[]): string[] {
	return [...paths].sort((left, right) => {
		const leftBase = path.posix.basename(left);
		const rightBase = path.posix.basename(right);
		const leftProfile = /^(?:application|bootstrap)-/.test(leftBase) ? 1 : 0;
		const rightProfile = /^(?:application|bootstrap)-/.test(rightBase) ? 1 : 0;
		if (leftProfile !== rightProfile) {
			return leftProfile - rightProfile;
		}
		return compareStrings(left, right);
	});
}

export async function detectJava(
	context: DetectorContext,
): Promise<DetectionResult> {
	const [maven, gradle] = await Promise.all([
		parseMaven(context),
		parseGradle(context),
	]);
	const factsByDir = mergeFactsMaps(maven.factsByDir, gradle.factsByDir);
	const edges: GraphEdge[] = [...maven.edges, ...gradle.edges];
	const allJvmSources = context.files.paths.filter(
		(relativePath) =>
			isJvmSource(relativePath) && !isDeniedBuildPath(relativePath),
	);
	const synthesizedDirs = new Set<string>();

	if (factsByDir.size === 0) {
		const hasMainSource = allJvmSources.some(
			(relativePath) => !isTestSource(relativePath),
		);
		if (!hasMainSource) {
			return { components: [], edges: [] };
		}
		factsByDir.set(".", createBuildFacts("."));
		synthesizedDirs.add(".");
	} else if (!factsByDir.has(".")) {
		factsByDir.set(".", createBuildFacts("."));
		synthesizedDirs.add(".");
	}

	const dirs = [...factsByDir.keys()].sort(compareStrings);
	const ownerOf = ownerResolver(dirs);
	const aggregates = new Map<string, ScanAggregate>();
	for (const dir of dirs) {
		aggregates.set(dir, createAggregate());
	}
	const aggregateFor = (dir: string): ScanAggregate => {
		const existing = aggregates.get(dir);
		if (existing !== undefined) {
			return existing;
		}
		const created = createAggregate();
		aggregates.set(dir, created);
		return created;
	};

	const sourcePaths = [...allJvmSources]
		.filter((relativePath) => !isTestSource(relativePath))
		.sort(compareStrings);
	for (const relativePath of sourcePaths) {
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
		const analysis = analyzeSource(text);
		const scan = scanSpringSource(relativePath, analysis, {
			routes: context.detectors.routes,
			config: context.detectors.config,
			routeLimit: ROUTE_LIMIT,
		});
		const aggregate = aggregateFor(owner);
		if (scan.entrypoint !== null) {
			aggregate.entrypoints.add(scan.entrypoint);
		}
		if (scan.routes.length > 0 && !routeCapReached(aggregate, owner, context)) {
			const remaining = ROUTE_LIMIT - aggregate.routes.length;
			aggregate.routes.push(...scan.routes.slice(0, remaining));
			if (scan.routes.length >= remaining) {
				routeCapReached(aggregate, owner, context);
			}
		}
		if (context.detectors.config) {
			aggregate.env.push(...scan.env);
		}
		if (context.detectors.database) {
			aggregate.entityTables.push(...scan.entityTables);
		}
	}

	if (context.detectors.config) {
		const configPaths = sortConfigPaths(
			context.files.paths.filter(
				(relativePath) =>
					isSpringConfigFile(relativePath) &&
					!isTestSource(relativePath) &&
					!isDeniedBuildPath(relativePath),
			),
		);
		for (const relativePath of configPaths) {
			const owner = ownerOf(relativePath);
			if (owner === null) {
				continue;
			}
			const parsed = await readConfigFile(context, relativePath);
			if (parsed === null) {
				continue;
			}
			const aggregate = aggregateFor(owner);
			mergeConfigFile(aggregate.config, parsed, context.redact);
			aggregate.env.push(...parsed.env);
		}
	}

	if (context.detectors.database) {
		const migrationPaths = context.files.paths
			.filter(
				(relativePath) =>
					isFlywayMigration(relativePath) &&
					!isTestSource(relativePath) &&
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
			const aggregate = aggregateFor(owner);
			aggregate.hasFlyway = true;
			aggregate.flywayTables.push(...extractFlywayTables(relativePath, text));
		}
	}

	const components: Component[] = [];
	let hasMaven = false;
	let hasGradle = false;
	for (const dir of dirs) {
		const facts = factsByDir.get(dir);
		if (facts === undefined) {
			continue;
		}
		if (facts.maven) {
			hasMaven = true;
		}
		if (facts.gradle) {
			hasGradle = true;
		}
		const aggregate = aggregateFor(dir);
		const language = detectLanguage(context, dir, facts);
		const frameworks = detectFrameworksFor(facts);
		const runtime = detectRuntime(facts, language);
		const fallbackName =
			dir === "."
				? path.basename(context.root) || "root"
				: path.posix.basename(dir);
		const name = facts.name ?? fallbackName;
		const hasJvmFilesUnder = allJvmSources.some((relativePath) =>
			fileBelongsToDir(relativePath, dir),
		);
		const kind = classifyKind(
			dir,
			facts,
			aggregate,
			synthesizedDirs,
			dirs,
			hasJvmFilesUnder,
		);
		const config = finalizeConfig(aggregate.config);
		const database = context.detectors.database
			? buildDatabaseInfo({
					engine: inferDatabaseEngine(facts),
					orm:
						hasJpaSignals(facts) || aggregate.entityTables.length > 0
							? "jpa"
							: null,
					migrations: aggregate.hasFlyway ? "flyway" : null,
					tables: [...aggregate.entityTables, ...aggregate.flywayTables],
				})
			: null;

		components.push({
			id: dir,
			name,
			path: dir,
			kind,
			ecosystem: "java",
			language,
			...(runtime === null ? {} : { runtime }),
			entrypoints: uniqueSorted([...aggregate.entrypoints]),
			scripts: {},
			dependencies: {
				runtime: sortDependenciesByName(facts.dependencies.runtime),
				dev: sortDependenciesByName(facts.dependencies.dev),
				internal: sortDependenciesByName(facts.dependencies.internal),
			},
			frameworks,
			env: aggregate.env,
			config,
			routes: aggregate.routes,
			database,
			docs: { readme: null, files: [] },
		});
	}

	components.sort((left, right) => compareStrings(left.id, right.id));

	const packageManagers: string[] = [];
	const buildSystems: string[] = [];
	if (hasMaven) {
		packageManagers.push("maven");
		buildSystems.push("maven");
	}
	if (hasGradle) {
		packageManagers.push("gradle");
		buildSystems.push("gradle");
	}
	const rootFacts = factsByDir.get(".");
	const system: DetectionSystemHints = {
		rootPackageName: rootFacts?.name ?? null,
		packageManagers,
		buildSystems,
		frameworks: [],
		databases: [],
	};

	return { components, edges, system };
}

export const javaDetector: EcosystemDetector = {
	id: "java",
	markers: [
		"pom.xml",
		"build.gradle",
		"build.gradle.kts",
		"settings.gradle",
		"settings.gradle.kts",
	],
	detect: detectJava,
};
