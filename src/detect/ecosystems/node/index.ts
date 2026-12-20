import path from "node:path";
import type {
	Component,
	Dependency,
	GraphEdge,
} from "../../../manifest/schema.ts";
import type {
	DetectionResult,
	DetectorContext,
	EcosystemDetector,
} from "../../registry.ts";
import { detectDatabase } from "./database.ts";
import { detectEnv } from "./env.ts";
import { detectFrameworks } from "./frameworks.ts";
import { loadPnpmLock } from "./lockfile.ts";
import {
	asString,
	asStringRecord,
	classifyComponentKind,
	collectEntrypoints,
	compareStrings,
	detectLanguage,
	type PackageJson,
	readPackageJson,
	sortedScripts,
} from "./package-json.ts";
import { detectRoutes } from "./routes.ts";
import { discoverNode } from "./workspaces.ts";

interface RawDependency {
	name: string;
	specifier: string;
	scope: "runtime" | "dev";
}

interface ResolvedDependencies {
	dependencies: Component["dependencies"];
	edges: GraphEdge[];
}

function collectRawDependencies(pkg: PackageJson | null): RawDependency[] {
	if (pkg === null) {
		return [];
	}
	const runtime = new Map<string, string>();
	for (const field of [
		pkg.dependencies,
		pkg.optionalDependencies,
		pkg.peerDependencies,
	]) {
		for (const [name, specifier] of Object.entries(asStringRecord(field))) {
			if (!runtime.has(name)) {
				runtime.set(name, specifier);
			}
		}
	}

	const dev = new Map<string, string>();
	for (const [name, specifier] of Object.entries(
		asStringRecord(pkg.devDependencies),
	)) {
		if (!runtime.has(name) && !dev.has(name)) {
			dev.set(name, specifier);
		}
	}

	const result: RawDependency[] = [];
	for (const [name, specifier] of runtime) {
		result.push({ name, specifier, scope: "runtime" });
	}
	for (const [name, specifier] of dev) {
		result.push({ name, specifier, scope: "dev" });
	}
	return result.sort((left, right) => compareStrings(left.name, right.name));
}

function resolveSpecifier(
	context: DetectorContext,
	name: string,
	specifier: string,
	catalog: Record<string, string>,
	catalogs: Record<string, Record<string, string>>,
): string {
	if (specifier === "catalog:") {
		const resolved = catalog[name];
		if (resolved === undefined) {
			context.warn(
				`unresolved catalog reference for "${name}" in the default catalog`,
			);
			return specifier;
		}
		return resolved;
	}
	if (specifier.startsWith("catalog:")) {
		const catalogName = specifier.slice("catalog:".length);
		const resolved = catalogs[catalogName]?.[name];
		if (resolved === undefined) {
			context.warn(
				`unresolved catalog reference for "${name}" in catalog "${catalogName}"`,
			);
			return specifier;
		}
		return resolved;
	}
	return specifier;
}

function sortByName<T extends { name: string }>(items: T[]): T[] {
	return items.sort((left, right) => compareStrings(left.name, right.name));
}

function resolveDependencies(
	context: DetectorContext,
	componentId: string,
	pkg: PackageJson | null,
	nameToId: ReadonlyMap<string, string>,
	catalog: Record<string, string>,
	catalogs: Record<string, Record<string, string>>,
	lock: ReadonlyMap<string, string> | undefined,
): ResolvedDependencies {
	const runtime: Dependency[] = [];
	const dev: Dependency[] = [];
	const internal: Dependency[] = [];
	const internalNames = new Set<string>();
	const edges: GraphEdge[] = [];

	for (const raw of collectRawDependencies(pkg)) {
		const specifier = resolveSpecifier(
			context,
			raw.name,
			raw.specifier,
			catalog,
			catalogs,
		);
		const targetId = nameToId.get(raw.name);
		if (targetId !== undefined && targetId !== componentId) {
			if (!internalNames.has(raw.name)) {
				internalNames.add(raw.name);
				internal.push({
					name: raw.name,
					specifier: context.redact(specifier),
					basis: "declared",
				});
				edges.push({
					from: componentId,
					to: targetId,
					type: "workspace",
				});
			}
			continue;
		}

		const resolved = lock?.get(raw.name) ?? null;
		const dependency: Dependency = {
			name: raw.name,
			specifier: context.redact(specifier),
			resolved,
			scope: raw.scope,
			managed: false,
			basis: resolved === null ? "declared" : "resolved",
		};
		if (raw.scope === "runtime") {
			runtime.push(dependency);
		} else {
			dev.push(dependency);
		}
	}

	return {
		dependencies: {
			runtime: sortByName(runtime),
			dev: sortByName(dev),
			internal: sortByName(internal),
		},
		edges,
	};
}

function sortEdges(edges: GraphEdge[]): GraphEdge[] {
	const seen = new Set<string>();
	const unique: GraphEdge[] = [];
	for (const edge of edges) {
		const key = `${edge.from}\u0000${edge.to}\u0000${edge.type}`;
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		unique.push(edge);
	}
	return unique.sort(
		(left, right) =>
			compareStrings(left.from, right.from) ||
			compareStrings(left.to, right.to) ||
			compareStrings(left.type, right.type),
	);
}

export const nodeDetector: EcosystemDetector = {
	id: "node",
	markers: ["package.json", "pnpm-workspace.yaml"],

	async detect(context: DetectorContext): Promise<DetectionResult> {
		const discovery = await discoverNode(context);
		if (
			discovery.rootPackage === null &&
			discovery.workspaceDirs.length === 0
		) {
			return { components: [], edges: [] };
		}

		const entries: Array<{
			id: string;
			dir: string;
			pkg: PackageJson | null;
		}> = [{ id: ".", dir: ".", pkg: discovery.rootPackage }];
		for (const dir of discovery.workspaceDirs) {
			const pkg = await readPackageJson(context, `${dir}/package.json`);
			entries.push({ id: dir, dir, pkg });
		}

		const nameToId = new Map<string, string>();
		for (const entry of entries) {
			const name = asString(entry.pkg?.name);
			if (name !== null && !nameToId.has(name)) {
				nameToId.set(name, entry.id);
			}
		}

		const lock = await loadPnpmLock(context);
		const envByComponent = context.detectors.config
			? await detectEnv(context, entries)
			: new Map();
		const routesByComponent = context.detectors.routes
			? await detectRoutes(context, entries)
			: new Map();
		const databaseByComponent = context.detectors.database
			? await detectDatabase(context, entries)
			: new Map();

		const components: Component[] = [];
		const edges: GraphEdge[] = [];

		for (const entry of entries) {
			const { id, dir, pkg } = entry;
			const isRoot = id === ".";
			const isWorkspaceRoot = isRoot && discovery.workspaceDirs.length > 0;
			const entrypoints = collectEntrypoints(pkg, dir, context.files);
			const kind = classifyComponentKind(pkg, isWorkspaceRoot, entrypoints);
			const fallbackName = isRoot
				? path.basename(context.root) || "root"
				: path.posix.basename(dir);
			const name = asString(pkg?.name) ?? fallbackName;
			const resolved = resolveDependencies(
				context,
				id,
				pkg,
				nameToId,
				discovery.catalog,
				discovery.catalogs,
				lock?.get(id),
			);
			edges.push(...resolved.edges);

			components.push({
				id,
				name,
				path: id,
				kind,
				ecosystem: "node",
				language: detectLanguage(context.files, dir),
				entrypoints,
				scripts: sortedScripts(pkg, context.redact),
				dependencies: resolved.dependencies,
				frameworks: detectFrameworks(resolved.dependencies, context.redact),
				env: envByComponent.get(id) ?? [],
				config: { keys: [], profiles: [], basePath: null },
				routes: routesByComponent.get(id) ?? [],
				database: databaseByComponent.get(id) ?? null,
				docs: { readme: null, files: [] },
			});
		}

		components.sort((left, right) => compareStrings(left.id, right.id));

		return {
			components,
			edges: sortEdges(edges),
			system: {
				rootPackageName: asString(discovery.rootPackage?.name),
				packageManagers: discovery.packageManagers,
				buildSystems: discovery.buildSystems,
				frameworks: [],
				databases: [],
			},
		};
	},
};
