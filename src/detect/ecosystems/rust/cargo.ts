import path from "node:path";
import { parse as parseToml } from "smol-toml";
import type {
	Component,
	Dependency,
	GraphEdge,
} from "../../../manifest/schema.ts";
import { matchesGlob } from "../../../util/glob.ts";
import type { DetectorContext } from "../../registry.ts";
import {
	asString,
	asStringArray,
	compareStrings,
	dirOf,
	isBuildNoiseDirectory,
	isDeniedBuildPath,
	isRecord,
	isRustSource,
	isTestSource,
	normalizeDir,
	readOptionalText,
	resolveInsideDir,
	uniqueSorted,
} from "./common.ts";

/**
 * Cargo manifest and workspace parser.
 *
 * Reads `Cargo.toml` files with `smol-toml`, expands `[workspace] members`
 * globs against the repository's file index, resolves `workspace = true`
 * dependencies from `[workspace.dependencies]`, and turns path/workspace
 * dependencies between scanned crates into internal dependencies and workspace
 * edges. Cargo is never executed and `Cargo.lock` is intentionally not parsed
 * (lockfile resolution is deferred). A malformed root `Cargo.toml` is fatal;
 * malformed nested manifests warn and are skipped.
 */

export interface RawCargoDependency {
	key: string;
	name: string;
	specifier: string | null;
	path: string | null;
	workspace: boolean;
	package: string | null;
	features: string[];
	optional: boolean;
	scope: "runtime" | "dev";
}

export interface CrateFacts {
	dir: string;
	packageName: string | null;
	version: string | null;
	edition: string | null;
	rustVersion: string | null;
	hasPackage: boolean;
	isWorkspaceRoot: boolean;
	isSynthesized: boolean;
	dependencies: Component["dependencies"];
	/** Lowercased features per resolved dependency crate name. */
	depFeatures: Map<string, Set<string>>;
	mainSource: boolean;
	binTargets: Array<{ name: string | null; path: string | null }>;
	entrypointCandidates: string[];
	hasBuildScript: boolean;
}

export interface CargoParseResult {
	factsByDir: Map<string, CrateFacts>;
	edges: GraphEdge[];
}

interface ParsedManifest {
	doc: Record<string, unknown>;
	workspace: Record<string, unknown> | null;
	packageRecord: Record<string, unknown> | null;
	workspaceMembers: string[];
	workspaceExcludes: string[];
	workspaceDeps: Map<string, RawCargoDependency>;
	workspacePackage: Record<string, unknown> | null;
	rawDependencies: RawCargoDependency[];
	binTargets: Array<{ name: string | null; path: string | null }>;
	hasBuildScript: boolean;
}

const CARGO_NOISE_DIRS = new Set(["target", "vendor", "node_modules", ".git"]);

function isCargoManifestPath(relativePath: string): boolean {
	const basename = path.posix.basename(relativePath);
	if (basename !== "Cargo.toml") {
		return false;
	}
	const segments = relativePath.split("/").slice(0, -1);
	return !segments.some((segment) =>
		CARGO_NOISE_DIRS.has(segment.toLowerCase()),
	);
}

function parseDependencyEntry(
	key: string,
	value: unknown,
	scope: "runtime" | "dev",
): RawCargoDependency | null {
	if (typeof value === "string") {
		return {
			key,
			name: key,
			specifier: value.trim().length > 0 ? value.trim() : null,
			path: null,
			workspace: false,
			package: null,
			features: [],
			optional: false,
			scope,
		};
	}
	if (!isRecord(value)) {
		return null;
	}
	const packageName = asString(value.package);
	return {
		key,
		name: packageName ?? key,
		specifier: asString(value.version),
		path: asString(value.path),
		workspace: value.workspace === true,
		package: packageName,
		features: asStringArray(value.features),
		optional: value.optional === true,
		scope,
	};
}

function parseDependencyTable(
	value: unknown,
	scope: "runtime" | "dev",
): RawCargoDependency[] {
	if (!isRecord(value)) {
		return [];
	}
	const result: RawCargoDependency[] = [];
	for (const key of Object.keys(value).sort(compareStrings)) {
		const parsed = parseDependencyEntry(key, value[key], scope);
		if (parsed !== null) {
			result.push(parsed);
		}
	}
	return result;
}

function parseBinTargets(value: unknown): Array<{
	name: string | null;
	path: string | null;
}> {
	if (!Array.isArray(value)) {
		return [];
	}
	const targets: Array<{ name: string | null; path: string | null }> = [];
	for (const entry of value) {
		if (!isRecord(entry)) {
			continue;
		}
		targets.push({
			name: asString(entry.name),
			path: asString(entry.path),
		});
	}
	return targets;
}

function parseManifestDocument(doc: Record<string, unknown>): ParsedManifest {
	const workspace = isRecord(doc.workspace) ? doc.workspace : null;
	const packageRecord = isRecord(doc.package) ? doc.package : null;
	const workspaceDeps = new Map<string, RawCargoDependency>();
	const rawWorkspaceDeps = workspace?.dependencies;
	if (isRecord(rawWorkspaceDeps)) {
		for (const key of Object.keys(rawWorkspaceDeps).sort(compareStrings)) {
			const parsed = parseDependencyEntry(
				key,
				rawWorkspaceDeps[key],
				"runtime",
			);
			if (parsed !== null) {
				workspaceDeps.set(key, parsed);
			}
		}
	}
	return {
		doc,
		workspace,
		packageRecord,
		workspaceMembers: asStringArray(workspace?.members),
		workspaceExcludes: asStringArray(workspace?.exclude),
		workspaceDeps,
		workspacePackage: isRecord(workspace?.package) ? workspace.package : null,
		rawDependencies: [
			...parseDependencyTable(doc.dependencies, "runtime"),
			...parseDependencyTable(doc["dev-dependencies"], "dev"),
			...parseDependencyTable(doc["build-dependencies"], "dev"),
		],
		binTargets: parseBinTargets(doc.bin),
		hasBuildScript: asString(doc.build) !== null,
	};
}

function packageString(
	packageRecord: Record<string, unknown> | null,
	workspacePackage: Record<string, unknown> | null,
	key: string,
): string | null {
	if (packageRecord === null) {
		return null;
	}
	const value = packageRecord[key];
	if (isRecord(value) && value.workspace === true) {
		return workspacePackage === null ? null : asString(workspacePackage[key]);
	}
	return asString(value);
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

function parseToolchainText(text: string): string | null {
	const lines = text.split(/\r?\n/);
	for (const rawLine of lines) {
		const line = rawLine.replace(/#.*$/, "").trim();
		if (line.length > 0) {
			return line;
		}
	}
	return null;
}

async function readToolchainVersion(
	context: DetectorContext,
	dir: string,
	cache: Map<string, string | null>,
): Promise<string | null> {
	const cached = cache.get(dir);
	if (cached !== undefined) {
		return cached;
	}
	let version: string | null = null;
	const tomlPath =
		dir === "." ? "rust-toolchain.toml" : `${dir}/rust-toolchain.toml`;
	if (context.files.has(tomlPath)) {
		const text = await readOptionalText(context, tomlPath, {
			warnOnBinary: true,
		});
		if (text !== null) {
			try {
				const parsed = parseToml(text);
				const toolchain = isRecord(parsed) ? parsed.toolchain : null;
				version = isRecord(toolchain) ? asString(toolchain.channel) : null;
			} catch {
				context.warn(`skipping malformed ${tomlPath}`);
			}
		}
	}
	const plainPath = dir === "." ? "rust-toolchain" : `${dir}/rust-toolchain`;
	if (version === null && context.files.has(plainPath)) {
		const text = await readOptionalText(context, plainPath, {
			warnOnBinary: true,
		});
		if (text !== null) {
			version = parseToolchainText(text);
		}
	}
	cache.set(dir, version);
	return version;
}

function createSyntheticFacts(dir: string): CrateFacts {
	return {
		dir,
		packageName: null,
		version: null,
		edition: null,
		rustVersion: null,
		hasPackage: false,
		isWorkspaceRoot: false,
		isSynthesized: true,
		dependencies: { runtime: [], dev: [], internal: [] },
		depFeatures: new Map(),
		mainSource: false,
		binTargets: [],
		entrypointCandidates: [],
		hasBuildScript: false,
	};
}

function addEdgeUnique(edges: GraphEdge[], from: string, to: string): void {
	if (from === to) {
		return;
	}
	if (
		edges.some(
			(edge) =>
				edge.from === from && edge.to === to && edge.type === "workspace",
		)
	) {
		return;
	}
	edges.push({ from, to, type: "workspace" });
}

function addFeature(
	map: Map<string, Set<string>>,
	name: string,
	features: readonly string[],
): void {
	let set = map.get(name);
	if (set === undefined) {
		set = new Set();
		map.set(name, set);
	}
	for (const feature of features) {
		set.add(feature.toLowerCase());
	}
}

export async function parseCargo(
	context: DetectorContext,
): Promise<CargoParseResult> {
	const edges: GraphEdge[] = [];
	const factsByDir = new Map<string, CrateFacts>();
	const manifests = new Map<string, ParsedManifest>();

	const cargoPaths = context.files.paths
		.filter(isCargoManifestPath)
		.sort(compareStrings);
	for (const relativePath of cargoPaths) {
		const dir = dirOf(relativePath);
		const text = await readOptionalText(context, relativePath, {
			warnOnBinary: true,
		});
		if (text === null) {
			continue;
		}
		let doc: Record<string, unknown>;
		try {
			const parsed = parseToml(text);
			if (!isRecord(parsed)) {
				throw new Error("expected a TOML table");
			}
			doc = parsed;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (relativePath === "Cargo.toml" || dir === "") {
				throw new Error(`malformed Cargo.toml: ${message}`);
			}
			context.warn(`skipping malformed ${relativePath}: ${message}`);
			continue;
		}
		manifests.set(dir, parseManifestDocument(doc));
	}

	const crateDirs = [...manifests.keys()].sort(compareStrings);
	const workspaceRootDirs = crateDirs.filter(
		(dir) => manifests.get(dir)?.workspace !== null,
	);

	// Assign each member crate to its nearest ancestor workspace root.
	const memberWorkspace = new Map<string, string>();
	for (const dir of crateDirs) {
		let chosen: string | null = null;
		for (const root of workspaceRootDirs) {
			if (root === dir) {
				continue;
			}
			if (!isDirAncestorOrSelf(root, dir)) {
				continue;
			}
			const manifest = manifests.get(root);
			if (manifest === undefined) {
				continue;
			}
			let matched = false;
			for (const memberPattern of manifest.workspaceMembers) {
				if (expandMemberPattern(memberPattern, crateDirs).includes(dir)) {
					matched = true;
					break;
				}
			}
			if (!matched) {
				continue;
			}
			if (
				manifest.workspaceExcludes.some(
					(pattern) =>
						expandMemberPattern(pattern, crateDirs).includes(dir) ||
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

	// Workspace member edges (root -> member). Explicit member entries that are
	// missing from the file index warn so stale workspace configuration is visible.
	for (const root of workspaceRootDirs) {
		const manifest = manifests.get(root);
		if (manifest === undefined) {
			continue;
		}
		for (const memberPattern of manifest.workspaceMembers) {
			const matched = expandMemberPattern(memberPattern, crateDirs).filter(
				(dir) => dir !== root,
			);
			if (matched.length === 0) {
				context.warn(
					`unresolved Cargo workspace member "${memberPattern}" in ${root === "." ? "Cargo.toml" : `${root}/Cargo.toml`}`,
				);
				continue;
			}
			for (const memberDir of matched) {
				if (memberWorkspace.get(memberDir) !== root) {
					continue;
				}
				addEdgeUnique(edges, root, memberDir);
			}
		}
	}

	const toolchainCache = new Map<string, string | null>();
	const fileSet = new Set(context.files.paths);

	for (const dir of crateDirs) {
		const manifest = manifests.get(dir);
		if (manifest === undefined) {
			continue;
		}
		const isWorkspaceRoot = manifest.workspace !== null;
		const packageRecord = manifest.packageRecord;
		const rootDir = memberWorkspace.get(dir) ?? dir;
		const rootManifest = manifests.get(rootDir);
		const workspacePackage =
			manifest.workspacePackage ?? rootManifest?.workspacePackage ?? null;
		const packageName =
			packageRecord === null ? null : asString(packageRecord.name);
		const version = packageString(packageRecord, workspacePackage, "version");
		const edition = packageString(packageRecord, workspacePackage, "edition");
		const packageRustVersion = packageString(
			packageRecord,
			workspacePackage,
			"rust-version",
		);
		const workspaceRootDir = rootDir !== dir ? rootDir : dir;
		const toolchain =
			(await readToolchainVersion(context, dir, toolchainCache)) ??
			(dir === "."
				? null
				: await readToolchainVersion(context, ".", toolchainCache));
		const rustVersion = toolchain ?? packageRustVersion;

		const dependencies: Component["dependencies"] = {
			runtime: [],
			dev: [],
			internal: [],
		};
		const depFeatures = new Map<string, Set<string>>();

		for (const raw of manifest.rawDependencies) {
			let dep: RawCargoDependency = { ...raw, features: [...raw.features] };
			let pathBaseDir = dir;
			if (raw.workspace) {
				const inherited = rootManifest?.workspaceDeps.get(raw.key);
				if (inherited === undefined) {
					context.warn(
						`unresolved workspace dependency "${raw.key}" in ${dir === "." ? "Cargo.toml" : `${dir}/Cargo.toml`}`,
					);
					dep = { ...dep, workspace: false };
				} else {
					dep = {
						key: raw.key,
						name: raw.package ?? inherited.name,
						specifier: raw.specifier ?? inherited.specifier,
						path: raw.path ?? inherited.path,
						workspace: true,
						package: raw.package ?? inherited.package,
						features: uniqueSorted([...inherited.features, ...raw.features]),
						optional: raw.optional || inherited.optional,
						scope: raw.scope,
					};
					// Workspace-declared paths are relative to the workspace root.
					if (raw.path === null && inherited.path !== null) {
						pathBaseDir = workspaceRootDir;
					}
				}
			}

			let internalTarget: string | null = null;
			if (dep.path !== null) {
				const resolved = resolveInsideDir(pathBaseDir, dep.path);
				const targetFacts =
					resolved === null ? undefined : factsByDir.get(resolved);
				const manifestForTarget =
					resolved === null ? undefined : manifests.get(resolved);
				if (
					resolved !== null &&
					resolved !== dir &&
					manifestForTarget !== undefined
				) {
					internalTarget = resolved;
					const targetName =
						targetFacts?.packageName ??
						asString(manifestForTarget.packageRecord?.name) ??
						dep.name;
					dependencies.internal.push({
						name: targetName,
						specifier: dep.specifier,
						basis: "declared",
					});
					addEdgeUnique(edges, dir, resolved);
				} else if (resolved !== null && resolved !== dir) {
					// A local path outside the scanned components remains a
					// declared dependency; the path itself is not emitted.
					const target =
						dep.scope === "runtime" ? dependencies.runtime : dependencies.dev;
					target.push({
						name: dep.name,
						specifier: dep.specifier,
						basis: "declared",
					});
					addFeature(depFeatures, dep.name, dep.features);
				}
			}

			if (internalTarget !== null) {
				continue;
			}
			const target =
				dep.scope === "runtime" ? dependencies.runtime : dependencies.dev;
			target.push({
				name: dep.name,
				specifier: dep.specifier,
				basis: "declared",
			});
			addFeature(depFeatures, dep.name, dep.features);
		}

		const mainPath = dir === "." ? "src/main.rs" : `${dir}/src/main.rs`;
		const mainSource = fileSet.has(mainPath);
		const binTargets = manifest.binTargets;
		const entrypointCandidates: string[] = [];
		if (mainSource) {
			entrypointCandidates.push(mainPath);
		}
		for (const target of binTargets) {
			if (target.path !== null) {
				const resolved = resolveInsideDir(dir, target.path);
				if (resolved !== null && fileSet.has(resolved)) {
					entrypointCandidates.push(resolved);
				}
				continue;
			}
			const name = target.name;
			if (name !== null) {
				const binPath =
					dir === "." ? `src/bin/${name}.rs` : `${dir}/src/bin/${name}.rs`;
				if (fileSet.has(binPath)) {
					entrypointCandidates.push(binPath);
				}
			}
		}
		// Every top-level `src/bin/*.rs` file is a binary target in Cargo.
		const binPrefix = dir === "." ? "src/bin/" : `${dir}/src/bin/`;
		for (const relativePath of context.files.paths) {
			if (
				relativePath.startsWith(binPrefix) &&
				relativePath.endsWith(".rs") &&
				!relativePath.slice(binPrefix.length).includes("/") &&
				!isTestSource(relativePath)
			) {
				entrypointCandidates.push(relativePath);
			}
		}

		factsByDir.set(dir, {
			dir,
			packageName,
			version,
			edition,
			rustVersion,
			hasPackage: packageRecord !== null,
			isWorkspaceRoot,
			isSynthesized: false,
			dependencies: {
				runtime: dependencies.runtime.sort((left, right) =>
					compareStrings(left.name, right.name),
				),
				dev: dependencies.dev.sort((left, right) =>
					compareStrings(left.name, right.name),
				),
				internal: dependencies.internal.sort((left, right) =>
					compareStrings(left.name, right.name),
				),
			},
			depFeatures,
			mainSource,
			binTargets,
			entrypointCandidates: uniqueSorted(entrypointCandidates),
			hasBuildScript: manifest.hasBuildScript,
		});
	}

	if (!factsByDir.has(".")) {
		const hasRustSource = context.files.paths.some(
			(relativePath) =>
				isRustSource(relativePath) &&
				!isBuildNoiseDirectory(relativePath) &&
				!isDeniedBuildPath(relativePath),
		);
		if (factsByDir.size > 0 || hasRustSource) {
			factsByDir.set(".", createSyntheticFacts("."));
		}
	}

	// If the root manifest declares workspace members, make sure member
	// directories with Cargo.toml that matched a glob were included; they are,
	// via crateDirs. A workspace root without a package is still a component.
	return { factsByDir, edges };
}

export function allDependencies(facts: CrateFacts): Dependency[] {
	return [
		...facts.dependencies.runtime,
		...facts.dependencies.dev,
		...facts.dependencies.internal,
	];
}

/** Return the crate name to use for a dependency when matching fingerprints. */
export function dependencyCrateName(dependency: Dependency): string {
	return dependency.name;
}
