import path from "node:path";
import type { ResolvedConfig } from "../config.ts";
import { formatDescription } from "../detect/docs.ts";
import type { FileIndex } from "../detect/files.ts";
import type { GitMetadata } from "../detect/git.ts";
import { createOwnership } from "../detect/ownership.ts";
import type { DetectionSystemHints } from "../detect/registry.ts";
import { isAbsolutePath } from "../util/paths.ts";
import { redact } from "../util/redact.ts";
import {
	type AirflowConsumedAsset,
	type AirflowDag,
	type AirflowDependency,
	type AirflowInfo,
	type AirflowProducedAsset,
	type AirflowTask,
	type Basis,
	type Component,
	type Dependency,
	type EnvVar,
	type Framework,
	type GraphEdge,
	type LanguageStat,
	type Manifest,
	ManifestSchema,
	type RuntimeInfo,
	SCHEMA_VERSION,
	type SystemDatabase,
	type Table,
} from "./schema.ts";

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
	".ts": "typescript",
	".tsx": "typescript",
	".mts": "typescript",
	".cts": "typescript",
	".js": "javascript",
	".jsx": "javascript",
	".mjs": "javascript",
	".cjs": "javascript",
	".java": "java",
	".kt": "kotlin",
	".kts": "kotlin",
	".py": "python",
	".go": "go",
	".rs": "rust",
	".rb": "ruby",
	".php": "php",
	".cs": "csharp",
	".swift": "swift",
	".scala": "scala",
	".c": "c",
	".h": "c",
	".cc": "cpp",
	".cpp": "cpp",
	".cxx": "cpp",
	".hpp": "cpp",
	".sql": "sql",
	".sh": "shell",
};

export interface BuildManifestOptions {
	root: string;
	git: GitMetadata | null;
	config: ResolvedConfig;
	files: FileIndex;
	components: readonly Component[];
	edges: readonly GraphEdge[];
	systemHints?: DetectionSystemHints;
	generator: { name: string; version: string };
	generatedAt?: string;
}

function compareStrings(left: string, right: string): number {
	if (left < right) {
		return -1;
	}
	if (left > right) {
		return 1;
	}
	return 0;
}

function uniqueSorted(values: readonly string[]): string[] {
	return [...new Set(values)].sort(compareStrings);
}

function sortDependencies(items: readonly Dependency[]): Dependency[] {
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

function sortFrameworks(items: readonly Framework[]): Framework[] {
	const seen = new Set<string>();
	const result: Framework[] = [];
	for (const item of items) {
		const key = `${item.name}\u0000${item.version ?? ""}\u0000${item.basis}`;
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		result.push({ ...item });
	}
	return result.sort(
		(left, right) =>
			compareStrings(left.name, right.name) ||
			compareStrings(left.version ?? "", right.version ?? "") ||
			compareStrings(left.basis, right.basis),
	);
}

const BASIS_PRIORITY: Record<Basis, number> = {
	declared: 0,
	config: 1,
	resolved: 2,
	heuristic: 3,
};

function normalizeEnv(items: readonly EnvVar[]): EnvVar[] {
	return [...items]
		.sort(
			(left, right) =>
				compareStrings(left.name, right.name) ||
				BASIS_PRIORITY[left.basis] - BASIS_PRIORITY[right.basis] ||
				compareStrings(left.source, right.source) ||
				compareStrings(left.confidence ?? "", right.confidence ?? ""),
		)
		.filter(
			(item, index, sorted) =>
				index === 0 || sorted[index - 1]?.name !== item.name,
		)
		.map((item) => ({ ...item }));
}

function normalizeTables(items: readonly Table[]): Table[] {
	return [...items]
		.sort(
			(left, right) =>
				compareStrings(left.name, right.name) ||
				BASIS_PRIORITY[left.basis] - BASIS_PRIORITY[right.basis] ||
				compareStrings(left.source ?? "", right.source ?? ""),
		)
		.filter(
			(item, index, sorted) =>
				index === 0 || sorted[index - 1]?.name !== item.name,
		)
		.map((item) => ({ ...item }));
}

function nullableCompare(left: string | null, right: string | null): number {
	return compareStrings(left ?? "", right ?? "");
}

function assetKey(asset: {
	name: string | null;
	uri: string | null;
	group: string | null;
}): string {
	return `${asset.name ?? ""}\u0000${asset.uri ?? ""}\u0000${asset.group ?? ""}`;
}

function compareAsset(
	left: { name: string | null; uri: string | null; group: string | null },
	right: { name: string | null; uri: string | null; group: string | null },
): number {
	return (
		nullableCompare(left.name, right.name) ||
		nullableCompare(left.uri, right.uri) ||
		nullableCompare(left.group, right.group)
	);
}

function normalizeAirflowTasks(items: readonly AirflowTask[]): AirflowTask[] {
	return [...items]
		.sort(
			(left, right) =>
				compareStrings(left.id, right.id) ||
				compareStrings(left.operator, right.operator) ||
				compareStrings(left.source, right.source),
		)
		.filter(
			(item, index, sorted) => index === 0 || sorted[index - 1]?.id !== item.id,
		)
		.map((item) => ({ ...item }));
}

function normalizeAirflowDependencies(
	items: readonly AirflowDependency[],
): AirflowDependency[] {
	return [...items]
		.sort(
			(left, right) =>
				compareStrings(left.from, right.from) ||
				compareStrings(left.to, right.to) ||
				compareStrings(left.source, right.source),
		)
		.filter(
			(item, index, sorted) =>
				index === 0 ||
				`${sorted[index - 1]?.from}\u0000${sorted[index - 1]?.to}` !==
					`${item.from}\u0000${item.to}`,
		)
		.map((item) => ({ ...item }));
}

function normalizeProducedAssets(
	items: readonly AirflowProducedAsset[],
): AirflowProducedAsset[] {
	const sorted = [...items].sort(
		(left, right) =>
			compareAsset(left, right) || compareStrings(left.source, right.source),
	);
	const merged = new Map<string, AirflowProducedAsset>();
	for (const item of sorted) {
		const anonymous =
			item.name === null && item.uri === null && item.group === null;
		const key = `${assetKey(item)}${anonymous ? `\u0000${item.source}` : ""}`;
		const existing = merged.get(key);
		if (existing === undefined) {
			merged.set(key, { ...item, tasks: uniqueSorted(item.tasks) });
			continue;
		}
		existing.tasks = uniqueSorted([...existing.tasks, ...item.tasks]);
	}
	return [...merged.values()].sort(
		(left, right) =>
			compareAsset(left, right) || compareStrings(left.source, right.source),
	);
}

function normalizeConsumedAssets(
	items: readonly AirflowConsumedAsset[],
): AirflowConsumedAsset[] {
	const sorted = [...items].sort(
		(left, right) =>
			compareAsset(left, right) ||
			compareStrings(left.via, right.via) ||
			compareStrings(left.source, right.source),
	);
	const merged = new Map<string, AirflowConsumedAsset>();
	for (const item of sorted) {
		const anonymous =
			item.name === null && item.uri === null && item.group === null;
		const key = `${assetKey(item)}\u0000${item.via}${anonymous ? `\u0000${item.source}` : ""}`;
		if (!merged.has(key)) {
			merged.set(key, { ...item });
		}
	}
	return [...merged.values()].sort(
		(left, right) =>
			compareAsset(left, right) ||
			compareStrings(left.via, right.via) ||
			compareStrings(left.source, right.source),
	);
}

function normalizeAirflowDags(items: readonly AirflowDag[]): AirflowDag[] {
	const sorted = [...items].sort(
		(left, right) =>
			compareStrings(left.id, right.id) ||
			compareStrings(left.source, right.source),
	);
	const merged = new Map<string, AirflowDag>();
	for (const item of sorted) {
		const existing = merged.get(item.id);
		if (existing === undefined) {
			merged.set(item.id, {
				...item,
				tasks: normalizeAirflowTasks(item.tasks),
				taskGroups: uniqueSorted(item.taskGroups),
				dependencies: normalizeAirflowDependencies(item.dependencies),
				producedAssets: normalizeProducedAssets(item.producedAssets),
				consumedAssets: normalizeConsumedAssets(item.consumedAssets),
			});
			continue;
		}
		if (existing.schedule === null && item.schedule !== null) {
			existing.schedule = item.schedule;
		} else if (
			existing.schedule !== null &&
			item.schedule !== null &&
			item.schedule < existing.schedule
		) {
			existing.schedule = item.schedule;
		}
		existing.tasks = normalizeAirflowTasks([...existing.tasks, ...item.tasks]);
		existing.taskGroups = uniqueSorted([
			...existing.taskGroups,
			...item.taskGroups,
		]);
		existing.dependencies = normalizeAirflowDependencies([
			...existing.dependencies,
			...item.dependencies,
		]);
		existing.producedAssets = normalizeProducedAssets([
			...existing.producedAssets,
			...item.producedAssets,
		]);
		existing.consumedAssets = normalizeConsumedAssets([
			...existing.consumedAssets,
			...item.consumedAssets,
		]);
	}
	return [...merged.values()].sort((left, right) =>
		compareStrings(left.id, right.id),
	);
}

function normalizeNamedAirflowFacts<T extends { source: string }>(
	items: readonly T[],
	nameOf: (item: T) => string,
): T[] {
	return [...items]
		.sort(
			(left, right) =>
				compareStrings(nameOf(left), nameOf(right)) ||
				compareStrings(left.source, right.source),
		)
		.filter(
			(item, index, sorted) =>
				index === 0 || nameOf(sorted[index - 1] as T) !== nameOf(item),
		)
		.map((item) => ({ ...item }));
}

function normalizeAirflow(info: AirflowInfo): AirflowInfo {
	return {
		dags: normalizeAirflowDags(info.dags),
		plugins: normalizeNamedAirflowFacts(info.plugins, (item) => item.name),
		connections: normalizeNamedAirflowFacts(
			info.connections,
			(item) => item.id,
		),
	};
}

function normalizeComponent(component: Component): Component {
	const scripts: Record<string, string> = {};
	for (const key of Object.keys(component.scripts).sort(compareStrings)) {
		scripts[key] = component.scripts[key] ?? "";
	}

	return {
		...component,
		entrypoints: uniqueSorted(component.entrypoints),
		scripts,
		dependencies: {
			runtime: sortDependencies(component.dependencies.runtime),
			dev: sortDependencies(component.dependencies.dev),
			internal: sortDependencies(component.dependencies.internal),
		},
		frameworks: sortFrameworks(component.frameworks),
		env: normalizeEnv(component.env),
		config: {
			keys: uniqueSorted(component.config.keys),
			profiles: uniqueSorted(component.config.profiles),
			basePath: component.config.basePath,
		},
		routes: [...component.routes]
			.sort(
				(left, right) =>
					compareStrings(left.path, right.path) ||
					compareStrings(left.method, right.method) ||
					compareStrings(left.source, right.source) ||
					compareStrings(left.framework, right.framework),
			)
			.filter(
				(item, index, items) =>
					index === 0 ||
					`${items[index - 1]?.path}\u0000${items[index - 1]?.method}\u0000${items[index - 1]?.source}\u0000${items[index - 1]?.framework}` !==
						`${item.path}\u0000${item.method}\u0000${item.source}\u0000${item.framework}`,
			),
		database:
			component.database === null
				? null
				: {
						...component.database,
						tables: normalizeTables(component.database.tables),
					},
		docs: {
			readme: component.docs.readme,
			files: uniqueSorted(component.docs.files ?? []),
		},
		...(component.airflow === undefined
			? {}
			: { airflow: normalizeAirflow(component.airflow) }),
	};
}

const ECOSYSTEM_BY_EXTENSION: Record<string, string> = {
	".ts": "node",
	".tsx": "node",
	".mts": "node",
	".cts": "node",
	".js": "node",
	".jsx": "node",
	".mjs": "node",
	".cjs": "node",
	".java": "java",
	".kt": "java",
	".kts": "java",
	".py": "python",
	".go": "go",
	".rs": "rust",
};

const KIND_PRIORITY: Record<Component["kind"], number> = {
	application: 5,
	service: 5,
	tool: 4,
	library: 3,
	"workspace-root": 2,
	unknown: 1,
};

function ecosystemSourceCounts(
	files: FileIndex,
	components: readonly Component[],
): Map<string, Map<string, number>> {
	const owner = createOwnership([
		...new Set(components.map((item) => item.path)),
	]);
	const counts = new Map<string, Map<string, number>>();
	for (const relativePath of files.paths) {
		const componentId = owner(relativePath);
		const ecosystem =
			ECOSYSTEM_BY_EXTENSION[path.posix.extname(relativePath).toLowerCase()];
		if (componentId === null || ecosystem === undefined) {
			continue;
		}
		let byEcosystem = counts.get(componentId);
		if (byEcosystem === undefined) {
			byEcosystem = new Map<string, number>();
			counts.set(componentId, byEcosystem);
		}
		byEcosystem.set(ecosystem, (byEcosystem.get(ecosystem) ?? 0) + 1);
	}
	return counts;
}

function primaryComponentFor(
	candidates: readonly Component[],
	counts: ReadonlyMap<string, ReadonlyMap<string, number>>,
): Component {
	let best = candidates[0];
	if (best === undefined) {
		throw new Error("Cannot merge an empty component group");
	}
	let bestCount = counts.get(best.id)?.get(best.ecosystem) ?? 0;
	for (let index = 1; index < candidates.length; index += 1) {
		const candidate = candidates[index];
		if (candidate === undefined) {
			continue;
		}
		const count = counts.get(candidate.id)?.get(candidate.ecosystem) ?? 0;
		const stronger =
			count > bestCount ||
			(count === bestCount &&
				best.language === null &&
				candidate.language !== null) ||
			(count === bestCount &&
				(best.language !== null) === (candidate.language !== null) &&
				KIND_PRIORITY[candidate.kind] > KIND_PRIORITY[best.kind]);
		if (stronger) {
			best = candidate;
			bestCount = count;
		}
	}
	return best;
}

function mergeDatabaseInfo(
	primary: Component["database"],
	others: readonly Component["database"][],
): Component["database"] {
	let merged = primary;
	for (const other of others) {
		if (other === null) {
			continue;
		}
		if (merged === null) {
			merged = { ...other, tables: [...other.tables] };
			continue;
		}
		merged = {
			engine: merged.engine ?? other.engine,
			orm: merged.orm ?? other.orm,
			migrations: merged.migrations ?? other.migrations,
			tables: [...merged.tables, ...other.tables],
		};
	}
	return merged;
}

function mergeDuplicateComponents(
	primary: Component,
	others: readonly Component[],
): Component {
	const components = [primary, ...others];
	const scripts: Record<string, string> = {};
	let basePath: string | null = null;
	let readme: string | null = null;
	let runtime = primary.runtime;
	for (const component of components) {
		for (const [key, value] of Object.entries(component.scripts)) {
			if (!(key in scripts)) {
				scripts[key] = value;
			}
		}
		basePath ??= component.config.basePath;
		readme ??= component.docs.readme;
		runtime ??= component.runtime;
	}
	const kind =
		primary.kind !== "unknown"
			? primary.kind
			: (components.find((component) => component.kind !== "unknown")?.kind ??
				primary.kind);
	const language =
		primary.language ??
		components.find((component) => component.language !== null)?.language ??
		null;
	const airflowContributions = components.flatMap((component) =>
		component.airflow === undefined ? [] : [component.airflow],
	);

	return {
		...primary,
		kind,
		language,
		...(runtime === undefined || runtime === null ? {} : { runtime }),
		entrypoints: components.flatMap((component) => component.entrypoints),
		scripts,
		dependencies: {
			runtime: components.flatMap(
				(component) => component.dependencies.runtime,
			),
			dev: components.flatMap((component) => component.dependencies.dev),
			internal: components.flatMap(
				(component) => component.dependencies.internal,
			),
		},
		frameworks: components.flatMap((component) => component.frameworks),
		env: components.flatMap((component) => component.env),
		config: {
			keys: components.flatMap((component) => component.config.keys),
			profiles: components.flatMap((component) => component.config.profiles),
			basePath,
		},
		routes: components.flatMap((component) => component.routes),
		database: mergeDatabaseInfo(
			primary.database,
			others.map((component) => component.database),
		),
		docs: {
			readme,
			files: components.flatMap((component) => component.docs.files),
		},
		...(airflowContributions.length === 0
			? {}
			: {
					airflow: {
						dags: airflowContributions.flatMap((info) => info.dags),
						plugins: airflowContributions.flatMap((info) => info.plugins),
						connections: airflowContributions.flatMap(
							(info) => info.connections,
						),
					},
				}),
	};
}

function fallbackRootComponent(root: string): Component {
	const name = path.basename(root) || "root";
	return {
		id: ".",
		name,
		path: ".",
		kind: "unknown",
		ecosystem: "unknown",
		language: null,
		entrypoints: [],
		scripts: {},
		dependencies: { runtime: [], dev: [], internal: [] },
		frameworks: [],
		env: [],
		config: { keys: [], profiles: [], basePath: null },
		routes: [],
		database: null,
		docs: { readme: null, files: [] },
	};
}

function aggregateLanguages(files: FileIndex): LanguageStat[] {
	const counts = new Map<string, number>();
	for (const relativePath of files.paths) {
		const extension = path.posix.extname(relativePath).toLowerCase();
		const language = LANGUAGE_BY_EXTENSION[extension];
		if (language === undefined) {
			continue;
		}
		counts.set(language, (counts.get(language) ?? 0) + 1);
	}
	return [...counts.entries()]
		.map(([name, fileCount]) => ({ name, files: fileCount }))
		.sort((left, right) => compareStrings(left.name, right.name));
}

function aggregateFrameworks(
	components: readonly Component[],
	hints: readonly Framework[],
): Framework[] {
	const seen = new Set<string>();
	const result: Framework[] = [];
	for (const framework of [
		...components.flatMap((component) => component.frameworks),
		...hints,
	]) {
		if (seen.has(framework.name)) {
			continue;
		}
		seen.add(framework.name);
		result.push({ ...framework });
	}
	return result.sort((left, right) => compareStrings(left.name, right.name));
}

function aggregateRuntimes(components: readonly Component[]): RuntimeInfo[] {
	const seen = new Set<string>();
	const result: RuntimeInfo[] = [];
	for (const component of components) {
		const runtime = component.runtime;
		if (runtime === undefined || runtime === null) {
			continue;
		}
		const key = `${runtime.name}\u0000${runtime.version ?? ""}\u0000${runtime.basis}`;
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		result.push({ ...runtime });
	}
	return result.sort(
		(left, right) =>
			compareStrings(left.name, right.name) ||
			compareStrings(left.version ?? "", right.version ?? "") ||
			compareStrings(left.basis, right.basis),
	);
}

function aggregateDatabases(
	components: readonly Component[],
	hints: readonly SystemDatabase[],
): SystemDatabase[] {
	const seen = new Set<string>();
	const databases: SystemDatabase[] = [];
	for (const component of components) {
		if (component.database === null) {
			continue;
		}
		const database: SystemDatabase = {
			engine: component.database.engine,
			orm: component.database.orm,
		};
		const key = `${database.engine ?? ""}\u0000${database.orm ?? ""}`;
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		databases.push(database);
	}
	for (const database of hints) {
		const key = `${database.engine ?? ""}\u0000${database.orm ?? ""}`;
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		databases.push({ ...database });
	}
	return databases.sort(
		(left, right) =>
			compareStrings(left.engine ?? "", right.engine ?? "") ||
			compareStrings(left.orm ?? "", right.orm ?? ""),
	);
}

function normalizeEdges(
	edges: readonly GraphEdge[],
	componentIds: ReadonlySet<string>,
): GraphEdge[] {
	const seen = new Set<string>();
	const result: GraphEdge[] = [];
	for (const edge of edges) {
		if (!componentIds.has(edge.from) || !componentIds.has(edge.to)) {
			continue;
		}
		const key = `${edge.from}\u0000${edge.to}\u0000${edge.type}`;
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		result.push({ ...edge });
	}
	return result.sort(
		(left, right) =>
			compareStrings(left.from, right.from) ||
			compareStrings(left.to, right.to) ||
			compareStrings(left.type, right.type),
	);
}

function assertRelative(value: string | null | undefined, label: string): void {
	if (typeof value === "string" && isAbsolutePath(value)) {
		throw new Error(`Manifest contains an absolute path in ${label}: ${value}`);
	}
}

function assertNoAbsolutePaths(manifest: Manifest): void {
	assertRelative(manifest.repository.root, "repository.root");
	for (const component of manifest.components) {
		assertRelative(component.id, `component "${component.id}" id`);
		assertRelative(component.path, `component "${component.id}" path`);
		for (const entrypoint of component.entrypoints) {
			assertRelative(entrypoint, `component "${component.id}" entrypoint`);
		}
		assertRelative(
			component.docs.readme,
			`component "${component.id}" docs.readme`,
		);
		for (const docFile of component.docs.files) {
			assertRelative(docFile, `component "${component.id}" docs.files`);
		}
		if (component.database !== null) {
			for (const table of component.database.tables) {
				assertRelative(
					table.source,
					`component "${component.id}" table "${table.name}" source`,
				);
			}
		}
		for (const route of component.routes) {
			assertRelative(route.source, `component "${component.id}" route source`);
		}
		for (const envVar of component.env) {
			assertRelative(envVar.source, `component "${component.id}" env source`);
		}
		if (component.airflow !== undefined) {
			for (const dag of component.airflow.dags) {
				assertRelative(dag.source, `component "${component.id}" DAG source`);
				for (const task of dag.tasks) {
					assertRelative(
						task.source,
						`component "${component.id}" DAG "${dag.id}" task source`,
					);
				}
				for (const dependency of dag.dependencies) {
					assertRelative(
						dependency.source,
						`component "${component.id}" DAG "${dag.id}" dependency source`,
					);
				}
				for (const asset of [...dag.producedAssets, ...dag.consumedAssets]) {
					assertRelative(
						asset.source,
						`component "${component.id}" DAG "${dag.id}" asset source`,
					);
				}
			}
			for (const fact of [
				...component.airflow.plugins,
				...component.airflow.connections,
			]) {
				assertRelative(
					fact.source,
					`component "${component.id}" Airflow fact source`,
				);
			}
		}
	}
}

/**
 * Assemble, sort, dedupe, and validate the manifest. The result is already
 * parsed through the schema, so callers can render it directly.
 */
export function buildManifest(options: BuildManifestOptions): Manifest {
	const grouped = new Map<string, Component[]>();
	for (const component of options.components) {
		const group = grouped.get(component.id);
		if (group === undefined) {
			grouped.set(component.id, [component]);
		} else {
			group.push(component);
		}
	}
	const counts = ecosystemSourceCounts(options.files, options.components);
	const byId = new Map<string, Component>();
	for (const [id, group] of grouped) {
		const primary = primaryComponentFor(group, counts);
		const merged = mergeDuplicateComponents(
			primary,
			group.filter((component) => component !== primary),
		);
		byId.set(id, normalizeComponent(merged));
	}
	if (!byId.has(".")) {
		byId.set(".", fallbackRootComponent(options.root));
	}
	const components = [...byId.values()].sort((left, right) =>
		compareStrings(left.id, right.id),
	);
	const componentIds = new Set(components.map((component) => component.id));

	const dirName = path.basename(options.root) || "root";
	const rootPackageName = options.systemHints?.rootPackageName ?? null;
	const systemId =
		options.config.system.id ??
		options.git?.remote ??
		rootPackageName ??
		dirName;
	const systemName = options.config.system.name ?? rootPackageName ?? dirName;
	const configuredDescription = options.config.system.description;
	const systemDescription =
		configuredDescription !== undefined
			? formatDescription(configuredDescription, redact)
			: (options.systemHints?.description ?? null);
	const runtimes = aggregateRuntimes(components);

	const manifest: Manifest = {
		schemaVersion: SCHEMA_VERSION,
		generator: {
			name: options.generator.name,
			version: options.generator.version,
		},
		...(options.generatedAt === undefined
			? {}
			: { generatedAt: options.generatedAt }),
		repository: {
			name: dirName,
			root: ".",
			vcs: options.git,
		},
		system: {
			id: systemId,
			name: systemName,
			description: systemDescription,
			languages: aggregateLanguages(options.files),
			...(runtimes.length > 0 ? { runtimes } : {}),
			packageManagers: uniqueSorted(options.systemHints?.packageManagers ?? []),
			buildSystems: uniqueSorted(options.systemHints?.buildSystems ?? []),
			frameworks: aggregateFrameworks(
				components,
				options.systemHints?.frameworks ?? [],
			),
			databases: aggregateDatabases(
				components,
				options.systemHints?.databases ?? [],
			),
		},
		components,
		graph: {
			edges: normalizeEdges(options.edges, componentIds),
		},
	};

	const parsed = ManifestSchema.parse(manifest);
	assertNoAbsolutePaths(parsed);
	return parsed;
}
