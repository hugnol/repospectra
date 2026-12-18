import path from "node:path";
import { parse as parseToml } from "smol-toml";
import type {
	Component,
	Dependency,
	GraphEdge,
} from "../../../manifest/schema.ts";
import { matchesGlob } from "../../../util/glob.ts";
import { createOwnership } from "../../ownership.ts";
import type { DetectorContext } from "../../registry.ts";
import {
	addEdge,
	asString,
	asStringArray,
	compareStrings,
	dirOf,
	fileBelongsToDir,
	isDeniedBuildPath,
	isNoiseDirectory,
	isPythonSource,
	isRecord,
	isTestSource,
	normalizeDir,
	readOptionalText,
	resolveInsideDir,
	uniqueSorted,
} from "./common.ts";

/**
 * Python project/workspace parser.
 *
 * Supports PEP 621 `[project]`, Poetry `[tool.poetry]`, uv workspaces
 * (`[tool.uv.workspace]`, `[tool.uv.sources]`), `[project.scripts]`,
 * Poetry scripts, and `requirements*.txt` files. Only declared/workspace
 * resolution is performed; lockfiles (`uv.lock`, `poetry.lock`) are not parsed
 * in this phase. A malformed root `pyproject.toml` is fatal; malformed nested
 * manifests and requirement files warn and are skipped.
 */

export interface RawPyDependency {
	name: string;
	specifier: string | null;
	scope: "runtime" | "dev";
	path: string | null;
}

export interface PySource {
	path: string | null;
	workspace: boolean;
}

export interface PythonProjectFacts {
	dir: string;
	name: string | null;
	hasProject: boolean;
	isWorkspaceRoot: boolean;
	isSynthesized: boolean;
	requiresPython: string | null;
	pythonVersionFile: string | null;
	poetry: boolean;
	dependencies: Component["dependencies"];
	entrypointCandidates: string[];
	scriptModules: string[];
}

export interface PythonParseResult {
	factsByDir: Map<string, PythonProjectFacts>;
	edges: GraphEdge[];
}

interface ParsedPyproject {
	dir: string;
	name: string | null;
	hasProject: boolean;
	isWorkspaceRoot: boolean;
	workspaceMembers: string[];
	workspaceExcludes: string[];
	sources: Map<string, PySource>;
	rawDependencies: RawPyDependency[];
	scriptModules: string[];
	requiresPython: string | null;
	poetry: boolean;
}

export function normalizePackageName(name: string): string {
	return name.trim().toLowerCase().replace(/[_.]+/g, "-");
}

/** Parse a PEP 508 / requirements line, returning name + version specifier. */
export function parseRequirement(
	raw: string,
): { name: string; specifier: string | null } | null {
	let line = raw.trim();
	if (line.length === 0 || line.startsWith("#") || line.startsWith("-")) {
		return null;
	}
	const hashIndex = line.indexOf(" #");
	if (hashIndex !== -1) {
		line = line.slice(0, hashIndex).trim();
	}
	const semicolon = line.indexOf(";");
	if (semicolon !== -1) {
		line = line.slice(0, semicolon).trim();
	}
	const match = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*(.*)$/.exec(
		line,
	);
	if (match === null) {
		return null;
	}
	const name = match[1] ?? "";
	if (name.length === 0) {
		return null;
	}
	let rest = (match[2] ?? "").trim();
	if (rest.startsWith("@")) {
		// Direct URL requirements can contain credentials; emit the name only.
		rest = "";
	}
	if (rest.length > 0 && !/^[<>=!~]/.test(rest)) {
		rest = "";
	}
	return { name, specifier: rest.length > 0 ? rest : null };
}

function parseRequirementList(value: unknown): Array<{
	name: string;
	specifier: string | null;
}> {
	return asStringArray(value)
		.map((entry) => parseRequirement(entry))
		.filter(
			(entry): entry is { name: string; specifier: string | null } =>
				entry !== null,
		);
}

function parsePoetryDependencies(
	value: unknown,
	scope: "runtime" | "dev",
): RawPyDependency[] {
	if (!isRecord(value)) {
		return [];
	}
	const result: RawPyDependency[] = [];
	for (const key of Object.keys(value).sort(compareStrings)) {
		if (normalizePackageName(key) === "python") {
			continue;
		}
		const entry = value[key];
		let specifier: string | null = null;
		let localPath: string | null = null;
		if (typeof entry === "string") {
			specifier = entry.trim().length > 0 ? entry.trim() : null;
		} else if (isRecord(entry)) {
			specifier = asString(entry.version);
			localPath = asString(entry.path);
			if (asString(entry.git) !== null || asString(entry.url) !== null) {
				specifier = null;
			}
		}
		result.push({ name: key, specifier, scope, path: localPath });
	}
	return result;
}

function parseSources(value: unknown): Map<string, PySource> {
	const sources = new Map<string, PySource>();
	if (!isRecord(value)) {
		return sources;
	}
	for (const [key, raw] of Object.entries(value)) {
		const normalizedKey = normalizePackageName(key);
		const entries = Array.isArray(raw) ? raw : [raw];
		for (const entry of entries) {
			if (!isRecord(entry)) {
				continue;
			}
			const sourcePath = asString(entry.path);
			const workspace = entry.workspace === true;
			if (sourcePath !== null || workspace) {
				sources.set(normalizedKey, { path: sourcePath, workspace });
			}
		}
	}
	return sources;
}

function parseScriptModules(value: unknown): string[] {
	if (!isRecord(value)) {
		return [];
	}
	const modules: string[] = [];
	for (const key of Object.keys(value).sort(compareStrings)) {
		const target = asString(value[key]);
		if (target === null) {
			continue;
		}
		const modulePath = target.split(":")[0]?.trim() ?? "";
		if (modulePath.length > 0) {
			modules.push(modulePath);
		}
	}
	return modules;
}

function isDevGroup(name: string): boolean {
	return /^(?:dev|develop|development|test|tests|testing|lint|docs?|typing)$/i.test(
		name,
	);
}

function parsePyprojectDocument(
	dir: string,
	doc: Record<string, unknown>,
): ParsedPyproject {
	const project = isRecord(doc.project) ? doc.project : null;
	const tool = isRecord(doc.tool) ? doc.tool : null;
	const poetry = isRecord(tool?.poetry) ? tool.poetry : null;
	const uv = isRecord(tool?.uv) ? tool.uv : null;
	const uvWorkspace = isRecord(uv?.workspace) ? uv.workspace : null;
	const name =
		asString(project?.name) ?? (poetry === null ? null : asString(poetry.name));
	const hasProject = project !== null || poetry !== null;

	const rawDependencies: RawPyDependency[] = [];
	if (project !== null) {
		for (const dep of parseRequirementList(project.dependencies)) {
			rawDependencies.push({ ...dep, scope: "runtime", path: null });
		}
		if (isRecord(project["optional-dependencies"])) {
			for (const group of Object.keys(project["optional-dependencies"]).sort(
				compareStrings,
			)) {
				const scope = isDevGroup(group) ? "dev" : "runtime";
				for (const dep of parseRequirementList(
					project["optional-dependencies"][group],
				)) {
					rawDependencies.push({ ...dep, scope, path: null });
				}
			}
		}
	}
	if (poetry !== null) {
		rawDependencies.push(
			...parsePoetryDependencies(poetry.dependencies, "runtime"),
		);
		rawDependencies.push(
			...parsePoetryDependencies(poetry["dev-dependencies"], "dev"),
		);
		if (isRecord(poetry.group)) {
			for (const groupName of Object.keys(poetry.group).sort(compareStrings)) {
				const group = poetry.group[groupName];
				if (!isRecord(group)) {
					continue;
				}
				rawDependencies.push(
					...parsePoetryDependencies(
						group.dependencies,
						isDevGroup(groupName) ? "dev" : "runtime",
					),
				);
			}
		}
	}

	const sources = parseSources(uv?.sources);
	const scriptModules = [
		...parseScriptModules(project?.scripts),
		...parseScriptModules(project?.["gui-scripts"]),
		...parseScriptModules(poetry?.scripts),
	];

	return {
		dir,
		name,
		hasProject,
		isWorkspaceRoot: uvWorkspace !== null,
		workspaceMembers: asStringArray(uvWorkspace?.members),
		workspaceExcludes: asStringArray(uvWorkspace?.exclude),
		sources,
		rawDependencies,
		scriptModules,
		requiresPython: asString(project?.["requires-python"]),
		poetry: poetry !== null,
	};
}

function isPyprojectPath(relativePath: string): boolean {
	return (
		path.posix.basename(relativePath) === "pyproject.toml" &&
		!isNoiseDirectory(relativePath)
	);
}

function patternHasGlob(pattern: string): boolean {
	return /[*?[]/.test(pattern);
}

function expandMemberPattern(
	pattern: string,
	candidateDirs: readonly string[],
): string[] {
	const trimmed = pattern.trim();
	if (trimmed.length === 0) {
		return [];
	}
	const normalized = trimmed.replace(/\\/g, "/").replace(/\/+$/, "");
	if (!patternHasGlob(normalized)) {
		const exact = normalizeDir(normalized);
		return exact === null ? [] : [exact];
	}
	return candidateDirs.filter((dir) => matchesGlob(dir, normalized));
}

function isDirAncestorOrSelf(ancestor: string, descendant: string): boolean {
	if (ancestor === ".") {
		return true;
	}
	return descendant === ancestor || descendant.startsWith(`${ancestor}/`);
}

function createSyntheticFacts(dir: string): PythonProjectFacts {
	return {
		dir,
		name: null,
		hasProject: false,
		isWorkspaceRoot: false,
		isSynthesized: true,
		requiresPython: null,
		pythonVersionFile: null,
		poetry: false,
		dependencies: { runtime: [], dev: [], internal: [] },
		entrypointCandidates: [],
		scriptModules: [],
	};
}

async function readPythonVersionFile(
	context: DetectorContext,
	dir: string,
	cache: Map<string, string | null>,
): Promise<string | null> {
	const cached = cache.get(dir);
	if (cached !== undefined) {
		return cached;
	}
	const relativePath =
		dir === "." ? ".python-version" : `${dir}/.python-version`;
	let version: string | null = null;
	if (context.files.has(relativePath)) {
		const text = await readOptionalText(context, relativePath, {
			warnOnBinary: true,
		});
		if (text !== null) {
			const line = text
				.split(/\r?\n/)
				.map((entry) => entry.trim())
				.find((entry) => entry.length > 0 && !entry.startsWith("#"));
			version = line ?? null;
		}
	}
	cache.set(dir, version);
	return version;
}

function resolveScriptModule(
	dir: string,
	moduleName: string,
	fileSet: ReadonlySet<string>,
): string[] {
	const parts = moduleName.split(".").filter((part) => part.length > 0);
	if (parts.length === 0) {
		return [];
	}
	const relativeBase = parts.join("/");
	const roots = dir === "." ? ["", "src"] : [dir, `${dir}/src`];
	const results: string[] = [];
	for (const root of roots) {
		for (const suffix of [".py", "/__init__.py"]) {
			const candidate =
				root.length === 0
					? `${relativeBase}${suffix}`
					: `${root}/${relativeBase}${suffix}`;
			if (fileSet.has(candidate)) {
				results.push(candidate);
			}
		}
	}
	return results;
}

function requirementScope(relativePath: string): "runtime" | "dev" {
	const basename = path.posix.basename(relativePath).toLowerCase();
	return /(?:^|[-_.])(dev|develop|test|tests|lint|docs?|typing)(?:[-_.]|\.)/.test(
		basename,
	)
		? "dev"
		: "runtime";
}

function isRequirementFile(relativePath: string): boolean {
	if (isNoiseDirectory(relativePath) || isDeniedBuildPath(relativePath)) {
		return false;
	}
	const basename = path.posix.basename(relativePath).toLowerCase();
	return /^requirements(?:[-_.][a-z0-9._-]+)?\.txt$/.test(basename);
}

function readRequirementLines(text: string): string[] {
	const lines = text
		.replace(/\\\r?\n/g, " ")
		.split(/\r?\n/)
		.map((line) => line.replace(/\s+#.*$/, "").trim())
		.filter((line) => line.length > 0 && !line.startsWith("#"));
	return lines;
}

function dedupeRuntimeDev(
	runtime: Dependency[],
	dev: Dependency[],
): { runtime: Dependency[]; dev: Dependency[] } {
	const runtimeNames = new Set<string>();
	const runtimeResult: Dependency[] = [];
	for (const dep of [...runtime].sort((left, right) =>
		compareStrings(left.name, right.name),
	)) {
		if (runtimeNames.has(dep.name)) {
			continue;
		}
		runtimeNames.add(dep.name);
		runtimeResult.push({ ...dep });
	}
	const devNames = new Set<string>();
	const devResult: Dependency[] = [];
	for (const dep of [...dev].sort((left, right) =>
		compareStrings(left.name, right.name),
	)) {
		if (runtimeNames.has(dep.name) || devNames.has(dep.name)) {
			continue;
		}
		devNames.add(dep.name);
		devResult.push({ ...dep });
	}
	return { runtime: runtimeResult, dev: devResult };
}

export async function parsePython(
	context: DetectorContext,
): Promise<PythonParseResult> {
	const edges: GraphEdge[] = [];
	const parsed = new Map<string, ParsedPyproject>();

	const pyprojectPaths = context.files.paths
		.filter(isPyprojectPath)
		.sort(compareStrings);
	for (const relativePath of pyprojectPaths) {
		const dir = dirOf(relativePath);
		const text = await readOptionalText(context, relativePath, {
			warnOnBinary: true,
		});
		if (text === null) {
			continue;
		}
		let doc: Record<string, unknown>;
		try {
			const raw = parseToml(text);
			if (!isRecord(raw)) {
				throw new Error("expected a TOML table");
			}
			doc = raw;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (relativePath === "pyproject.toml") {
				throw new Error(`malformed pyproject.toml: ${message}`);
			}
			context.warn(`skipping malformed ${relativePath}: ${message}`);
			continue;
		}
		parsed.set(dir, parsePyprojectDocument(dir, doc));
	}

	const projectDirs = [...parsed.keys()].sort(compareStrings);
	const workspaceRootDirs = projectDirs.filter(
		(dir) => parsed.get(dir)?.isWorkspaceRoot === true,
	);
	const memberWorkspace = new Map<string, string>();
	for (const dir of projectDirs) {
		let chosen: string | null = null;
		for (const root of workspaceRootDirs) {
			if (root === dir || !isDirAncestorOrSelf(root, dir)) {
				continue;
			}
			const manifest = parsed.get(root);
			if (manifest === undefined) {
				continue;
			}
			const matched = manifest.workspaceMembers.some((pattern) =>
				expandMemberPattern(pattern, projectDirs).includes(dir),
			);
			if (!matched) {
				continue;
			}
			if (
				manifest.workspaceExcludes.some(
					(pattern) =>
						expandMemberPattern(pattern, projectDirs).includes(dir) ||
						(!patternHasGlob(pattern.trim()) && normalizeDir(pattern) === dir),
				)
			) {
				continue;
			}
			if (chosen === null || root.length > chosen.length) {
				chosen = root;
			}
		}
		if (chosen !== null) {
			memberWorkspace.set(dir, chosen);
		}
	}

	for (const root of workspaceRootDirs) {
		const manifest = parsed.get(root);
		if (manifest === undefined) {
			continue;
		}
		for (const memberPattern of manifest.workspaceMembers) {
			const matched = expandMemberPattern(memberPattern, projectDirs).filter(
				(dir) => dir !== root,
			);
			if (matched.length === 0) {
				context.warn(
					`unresolved uv workspace member "${memberPattern}" in ${root === "." ? "pyproject.toml" : `${root}/pyproject.toml`}`,
				);
				continue;
			}
			for (const memberDir of matched) {
				if (memberWorkspace.get(memberDir) === root) {
					addEdge(edges, root, memberDir);
				}
			}
		}
	}

	const fileSet = new Set(context.files.paths);
	const nameToDir = new Map<string, string>();
	for (const dir of projectDirs) {
		const manifest = parsed.get(dir);
		if (manifest?.name !== null && manifest?.name !== undefined) {
			const key = normalizePackageName(manifest.name);
			if (!nameToDir.has(key)) {
				nameToDir.set(key, dir);
			}
		}
	}
	const targetName = (dir: string): string | null =>
		parsed.get(dir)?.name ?? null;

	const factsByDir = new Map<string, PythonProjectFacts>();
	const toolchainCache = new Map<string, string | null>();

	for (const dir of projectDirs) {
		const manifest = parsed.get(dir);
		if (manifest === undefined) {
			continue;
		}
		const workspaceRoot = memberWorkspace.get(dir) ?? dir;
		const rootManifest = parsed.get(workspaceRoot);
		const effectiveSources = new Map<string, PySource>();
		for (const [key, value] of manifest.sources) {
			effectiveSources.set(key, value);
		}
		if (workspaceRoot !== dir && rootManifest !== undefined) {
			for (const [key, value] of rootManifest.sources) {
				if (!effectiveSources.has(key)) {
					effectiveSources.set(key, value);
				}
			}
		}

		const runtime: Dependency[] = [];
		const dev: Dependency[] = [];
		const internal: Dependency[] = [];
		for (const raw of manifest.rawDependencies) {
			const normalizedName = normalizePackageName(raw.name);
			const ownSource = manifest.sources.get(normalizedName);
			const source = ownSource ?? effectiveSources.get(normalizedName);
			let targetDir: string | null = null;
			const localPath = raw.path ?? source?.path ?? null;
			if (localPath !== null) {
				const baseDir =
					raw.path !== null || ownSource?.path != null
						? dir
						: workspaceRoot !== dir &&
								rootManifest?.sources.get(normalizedName)?.path != null
							? workspaceRoot
							: dir;
				const resolved = resolveInsideDir(baseDir, localPath);
				if (resolved !== null && resolved !== dir && parsed.has(resolved)) {
					targetDir = resolved;
				}
			}
			if (targetDir === null && source?.workspace === true) {
				const resolved = nameToDir.get(normalizePackageName(raw.name));
				if (resolved !== undefined && resolved !== dir) {
					targetDir = resolved;
				}
			}
			if (targetDir !== null) {
				const name = targetName(targetDir) ?? raw.name;
				internal.push({
					name,
					specifier: raw.specifier,
					basis: "declared",
				});
				addEdge(edges, dir, targetDir);
				continue;
			}
			const dep: Dependency = {
				name: raw.name,
				specifier: raw.specifier,
				basis: "declared",
			};
			if (raw.scope === "runtime") {
				runtime.push(dep);
			} else {
				dev.push(dep);
			}
		}

		const entrypointCandidates: string[] = [];
		for (const moduleName of manifest.scriptModules) {
			entrypointCandidates.push(
				...resolveScriptModule(dir, moduleName, fileSet),
			);
		}

		const pythonVersionFile =
			(await readPythonVersionFile(context, dir, toolchainCache)) ??
			(dir === "."
				? null
				: await readPythonVersionFile(context, ".", toolchainCache));

		factsByDir.set(dir, {
			dir,
			name: manifest.name,
			hasProject: manifest.hasProject,
			isWorkspaceRoot: manifest.isWorkspaceRoot,
			isSynthesized: false,
			requiresPython: manifest.requiresPython,
			pythonVersionFile,
			poetry: manifest.poetry,
			dependencies: {
				runtime: runtime.sort((left, right) =>
					compareStrings(left.name, right.name),
				),
				dev: dev.sort((left, right) => compareStrings(left.name, right.name)),
				internal: internal.sort((left, right) =>
					compareStrings(left.name, right.name),
				),
			},
			entrypointCandidates: uniqueSorted(entrypointCandidates),
			scriptModules: manifest.scriptModules,
		});
	}

	if (!factsByDir.has(".")) {
		const hasPythonSource = context.files.paths.some(
			(relativePath) =>
				isPythonSource(relativePath) &&
				!isNoiseDirectory(relativePath) &&
				!isDeniedBuildPath(relativePath),
		);
		if (factsByDir.size > 0 || hasPythonSource) {
			factsByDir.set(".", createSyntheticFacts("."));
		}
	}

	// requirements*.txt files contribute declared dependencies to the component
	// that owns them (deepest project directory).
	const dirs = [...factsByDir.keys()].sort(compareStrings);
	const ownerOf = createOwnership(dirs);
	const requirementPaths = context.files.paths
		.filter(isRequirementFile)
		.sort(compareStrings);
	for (const relativePath of requirementPaths) {
		const owner = ownerOf(relativePath);
		if (owner === null) {
			continue;
		}
		const facts = factsByDir.get(owner);
		if (facts === undefined) {
			continue;
		}
		const text = await readOptionalText(context, relativePath, {
			warnOnBinary: true,
		});
		if (text === null) {
			continue;
		}
		const scope = requirementScope(relativePath);
		for (const line of readRequirementLines(text)) {
			const parsedRequirement = parseRequirement(line);
			if (parsedRequirement === null) {
				continue;
			}
			const dep: Dependency = {
				name: parsedRequirement.name,
				specifier: parsedRequirement.specifier,
				basis: "declared",
			};
			if (scope === "runtime") {
				facts.dependencies.runtime.push(dep);
			} else {
				facts.dependencies.dev.push(dep);
			}
		}
	}

	for (const facts of factsByDir.values()) {
		const deduped = dedupeRuntimeDev(
			facts.dependencies.runtime,
			facts.dependencies.dev,
		);
		const internalSeen = new Set<string>();
		const internal = facts.dependencies.internal
			.filter((dep) => {
				if (internalSeen.has(dep.name)) {
					return false;
				}
				internalSeen.add(dep.name);
				return true;
			})
			.sort((left, right) => compareStrings(left.name, right.name));
		facts.dependencies = {
			runtime: deduped.runtime,
			dev: deduped.dev,
			internal,
		};
	}

	return { factsByDir, edges };
}

export function hasPythonFilesUnder(
	files: readonly string[],
	dir: string,
): boolean {
	return files.some(
		(relativePath) =>
			fileBelongsToDir(relativePath, dir) &&
			isPythonSource(relativePath) &&
			!isTestSource(relativePath),
	);
}
