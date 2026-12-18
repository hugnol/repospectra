import { parse as parseYaml } from "yaml";
import { matchesGlob } from "../../../util/glob.ts";
import type { FileIndex } from "../../files.ts";
import type { DetectorContext } from "../../registry.ts";
import {
	asString,
	asStringRecord,
	compareStrings,
	isRecord,
	type PackageJson,
	readPackageJson,
} from "./package-json.ts";

export interface PnpmWorkspaceConfig {
	packages: string[];
	catalog: Record<string, string>;
	catalogs: Record<string, Record<string, string>>;
}

export interface NodeDiscovery {
	rootPackage: PackageJson | null;
	workspaceDirs: string[];
	catalog: Record<string, string>;
	catalogs: Record<string, Record<string, string>>;
	packageManagers: string[];
	buildSystems: string[];
}

function stringList(value: unknown): string[] {
	if (!Array.isArray(value)) {
		return [];
	}
	const result: string[] = [];
	for (const entry of value) {
		const parsed = asString(entry);
		if (parsed !== null) {
			result.push(parsed);
		}
	}
	return result;
}

export async function readPnpmWorkspace(
	context: DetectorContext,
): Promise<PnpmWorkspaceConfig | null> {
	if (!context.files.has("pnpm-workspace.yaml")) {
		return null;
	}
	const text = await context.read("pnpm-workspace.yaml");
	if (text === null) {
		throw new Error("Malformed pnpm-workspace.yaml: file is not UTF-8 text");
	}

	let document: unknown;
	try {
		document = parseYaml(text);
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		throw new Error(`Malformed pnpm-workspace.yaml: ${detail}`);
	}

	if (document === null || document === undefined) {
		return { packages: [], catalog: {}, catalogs: {} };
	}
	if (!isRecord(document)) {
		throw new Error("Malformed pnpm-workspace.yaml: expected a mapping");
	}

	const catalog = asStringRecord(document.catalog);
	const catalogs: Record<string, Record<string, string>> = {};
	if (isRecord(document.catalogs)) {
		for (const [name, value] of Object.entries(document.catalogs)) {
			if (isRecord(value)) {
				catalogs[name] = asStringRecord(value);
			}
		}
	}

	return {
		packages: stringList(document.packages),
		catalog,
		catalogs,
	};
}

function workspacePatterns(rootPackage: PackageJson | null): string[] {
	const workspaces = rootPackage?.workspaces;
	if (Array.isArray(workspaces)) {
		return stringList(workspaces);
	}
	if (isRecord(workspaces)) {
		return stringList(workspaces.packages);
	}
	return [];
}

export function expandWorkspaceDirs(
	files: FileIndex,
	patterns: readonly string[],
): string[] {
	if (patterns.length === 0) {
		return [];
	}
	const seen = new Set<string>();
	for (const relativePath of files.paths) {
		if (!relativePath.endsWith("/package.json")) {
			continue;
		}
		const directory = relativePath.slice(0, -"/package.json".length);
		if (directory.length === 0) {
			continue;
		}
		if (patterns.some((pattern) => matchesGlob(directory, pattern))) {
			seen.add(directory);
		}
	}
	return [...seen].sort(compareStrings);
}

function detectPackageManagers(
	context: DetectorContext,
	rootPackage: PackageJson | null,
): string[] {
	const declared = asString(rootPackage?.packageManager);
	if (declared !== null) {
		return [declared];
	}

	const managers = new Set<string>();
	if (
		context.files.has("pnpm-lock.yaml") ||
		context.files.has("pnpm-workspace.yaml")
	) {
		managers.add("pnpm");
	}
	if (
		context.files.has("package-lock.json") ||
		context.files.has("npm-shrinkwrap.json")
	) {
		managers.add("npm");
	}
	if (context.files.has("yarn.lock")) {
		managers.add("yarn");
	}
	if (context.files.has("bun.lock") || context.files.has("bun.lockb")) {
		managers.add("bun");
	}
	return [...managers].sort(compareStrings);
}

function detectBuildSystems(context: DetectorContext): string[] {
	const buildSystems: string[] = [];
	if (context.files.has("turbo.json")) {
		buildSystems.push("turbo");
	}
	if (context.files.has("nx.json")) {
		buildSystems.push("nx");
	}
	if (context.files.has("lerna.json")) {
		buildSystems.push("lerna");
	}
	return buildSystems.sort(compareStrings);
}

export async function discoverNode(
	context: DetectorContext,
): Promise<NodeDiscovery> {
	const rootPackage = await readPackageJson(context, "package.json");
	const pnpmWorkspace = await readPnpmWorkspace(context);

	const patterns = [
		...(pnpmWorkspace?.packages ?? []),
		...workspacePatterns(rootPackage),
	];

	return {
		rootPackage,
		workspaceDirs: expandWorkspaceDirs(context.files, patterns),
		catalog: pnpmWorkspace?.catalog ?? {},
		catalogs: pnpmWorkspace?.catalogs ?? {},
		packageManagers: detectPackageManagers(context, rootPackage),
		buildSystems: detectBuildSystems(context),
	};
}
