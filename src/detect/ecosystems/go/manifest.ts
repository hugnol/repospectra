import path from "node:path";
import type {
	Component,
	Dependency,
	GraphEdge,
} from "../../../manifest/schema.ts";
import type { DetectorContext } from "../../registry.ts";
import {
	addEdge,
	compareStrings,
	dirOf,
	isDeniedBuildPath,
	isGoSource,
	isNoiseDirectory,
	readOptionalText,
	resolveInsideDir,
	uniqueSorted,
} from "./common.ts";

/**
 * Go module and workspace parser.
 *
 * Parses `go.mod` (`module`, `go`, `toolchain`, `require`, `replace`) and
 * `go.work` (`go`, `toolchain`, `use`, `replace`) as text. Local `replace`
 * targets and modules used by a `go.work` workspace become internal
 * dependencies and workspace edges. Module replacements resolved via
 * `go.work` take precedence over `go.mod` replacements. No commands are run
 * and module downloads never happen. A malformed root `go.mod` is fatal;
 * malformed nested manifests and `go.work` files warn and are skipped.
 */

export interface RawGoRequirement {
	module: string;
	version: string;
	indirect: boolean;
}

export interface GoReplace {
	oldPath: string;
	oldVersion: string | null;
	newPath: string;
	newVersion: string | null;
}

export interface ParsedGoMod {
	dir: string;
	modulePath: string | null;
	goVersion: string | null;
	toolchain: string | null;
	requires: RawGoRequirement[];
	replaces: GoReplace[];
}

export interface ParsedGoWork {
	dir: string;
	goVersion: string | null;
	toolchain: string | null;
	uses: string[];
	replaces: GoReplace[];
}

export interface GoModuleFacts {
	dir: string;
	modulePath: string | null;
	goVersion: string | null;
	toolchain: string | null;
	hasGoMod: boolean;
	isWorkspaceRoot: boolean;
	isSynthesized: boolean;
	dependencies: Component["dependencies"];
	entrypoints: string[];
}

export interface GoParseResult {
	factsByDir: Map<string, GoModuleFacts>;
	edges: GraphEdge[];
	workspaceRoot: string | null;
	hasGoMod: boolean;
	hasGoWork: boolean;
}

function unquoteGoToken(token: string): string {
	if (token.startsWith('"') && token.endsWith('"') && token.length >= 2) {
		return token.slice(1, -1);
	}
	return token;
}

function splitComment(line: string): { content: string; comment: string } {
	const index = line.indexOf("//");
	if (index === -1) {
		return { content: line.trim(), comment: "" };
	}
	return {
		content: line.slice(0, index).trim(),
		comment: line.slice(index + 2).trim(),
	};
}

function tokenize(line: string): string[] {
	const tokens: string[] = [];
	let current = "";
	let quoted = false;
	for (let index = 0; index < line.length; index += 1) {
		const character = line[index] ?? "";
		if (character === '"') {
			quoted = !quoted;
			current += character;
			continue;
		}
		if (!quoted && /\s/.test(character)) {
			if (current.length > 0) {
				tokens.push(current);
				current = "";
			}
			continue;
		}
		current += character;
	}
	if (current.length > 0) {
		tokens.push(current);
	}
	return tokens;
}

function parseRequireLine(
	line: string,
	comment: string,
): RawGoRequirement | null {
	const tokens = tokenize(line).map(unquoteGoToken);
	if (tokens.length < 2) {
		return null;
	}
	const module = tokens[0];
	const version = tokens[1];
	if (module === undefined || version === undefined) {
		return null;
	}
	return {
		module,
		version,
		indirect: /\bindirect\b/.test(comment),
	};
}

export function parseGoReplaceLine(line: string): GoReplace | null {
	const arrow = line.indexOf("=>");
	if (arrow === -1) {
		return null;
	}
	const left = tokenize(line.slice(0, arrow)).map(unquoteGoToken);
	const right = tokenize(line.slice(arrow + 2)).map(unquoteGoToken);
	if (left.length === 0 || right.length === 0) {
		return null;
	}
	const oldPath = left[0];
	const newPath = right[0];
	if (oldPath === undefined || newPath === undefined) {
		return null;
	}
	return {
		oldPath,
		oldVersion: left[1] ?? null,
		newPath,
		newVersion: right[1] ?? null,
	};
}

function isLocalReplacementPath(value: string): boolean {
	return (
		value.startsWith("./") ||
		value.startsWith("../") ||
		value.startsWith("/") ||
		/^[A-Za-z]:[\\/]/.test(value)
	);
}

export function isLocalReplacement(replace: GoReplace): boolean {
	return replace.newVersion === null && isLocalReplacementPath(replace.newPath);
}

export function parseGoModText(dir: string, text: string): ParsedGoMod {
	const result: ParsedGoMod = {
		dir,
		modulePath: null,
		goVersion: null,
		toolchain: null,
		requires: [],
		replaces: [],
	};
	let section: "require" | "replace" | "skip" | null = null;
	for (const rawLine of text.split(/\r?\n/)) {
		const { content, comment } = splitComment(rawLine);
		if (content.length === 0) {
			continue;
		}
		if (section !== null) {
			if (content === ")") {
				section = null;
				continue;
			}
			if (section === "skip") {
				continue;
			}
			if (section === "require") {
				const requirement = parseRequireLine(content, comment);
				if (requirement !== null) {
					result.requires.push(requirement);
				}
			} else {
				const replace = parseGoReplaceLine(content);
				if (replace !== null) {
					result.replaces.push(replace);
				}
			}
			continue;
		}
		if (content === "require (" || content === "require(") {
			section = "require";
			continue;
		}
		if (content === "replace (" || content === "replace(") {
			section = "replace";
			continue;
		}
		const tokens = tokenize(content);
		const keyword = tokens[0];
		if (keyword === "module") {
			const value = tokens[1];
			if (value !== undefined) {
				result.modulePath = unquoteGoToken(value);
			}
			continue;
		}
		if (keyword === "go") {
			result.goVersion = tokens[1] ?? null;
			continue;
		}
		if (keyword === "toolchain") {
			result.toolchain = tokens[1] ?? null;
			continue;
		}
		if (keyword === "require") {
			const rest = content.slice("require".length).trim();
			const requirement = parseRequireLine(rest, comment);
			if (requirement !== null) {
				result.requires.push(requirement);
			}
			continue;
		}
		if (keyword === "replace") {
			const rest = content.slice("replace".length).trim();
			const replace = parseGoReplaceLine(rest);
			if (replace !== null) {
				result.replaces.push(replace);
			}
			continue;
		}
		if (keyword === "exclude" || keyword === "retract" || keyword === "tool") {
			// Excluded/retracted versions and tool directives are not emitted.
			const rest = content.slice(keyword.length).trim();
			if (rest === "(" || rest.endsWith("(")) {
				section = "skip";
			}
		}
	}
	if (section !== null) {
		throw new Error("unterminated block");
	}
	if (result.modulePath === null) {
		throw new Error("missing module directive");
	}
	return result;
}

export function parseGoWorkText(dir: string, text: string): ParsedGoWork {
	const result: ParsedGoWork = {
		dir,
		goVersion: null,
		toolchain: null,
		uses: [],
		replaces: [],
	};
	let section: "use" | "replace" | null = null;
	for (const rawLine of text.split(/\r?\n/)) {
		const { content } = splitComment(rawLine);
		if (content.length === 0) {
			continue;
		}
		if (section !== null) {
			if (content === ")") {
				section = null;
				continue;
			}
			if (section === "use") {
				for (const token of tokenize(content).map(unquoteGoToken)) {
					if (token.length > 0) {
						result.uses.push(token);
					}
				}
			} else if (section === "replace") {
				const replace = parseGoReplaceLine(content);
				if (replace !== null) {
					result.replaces.push(replace);
				}
			}
			continue;
		}
		if (content === "use (" || content === "use(") {
			section = "use";
			continue;
		}
		if (content === "replace (" || content === "replace(") {
			section = "replace";
			continue;
		}
		const tokens = tokenize(content);
		const keyword = tokens[0];
		if (keyword === "go") {
			result.goVersion = tokens[1] ?? null;
			continue;
		}
		if (keyword === "toolchain") {
			result.toolchain = tokens[1] ?? null;
			continue;
		}
		if (keyword === "use") {
			const rest = content.slice("use".length).trim();
			for (const token of tokenize(rest).map(unquoteGoToken)) {
				if (token.length > 0) {
					result.uses.push(token);
				}
			}
			continue;
		}
		if (keyword === "replace") {
			const rest = content.slice("replace".length).trim();
			const replace = parseGoReplaceLine(rest);
			if (replace !== null) {
				result.replaces.push(replace);
			}
		}
	}
	if (section !== null) {
		throw new Error("unterminated block");
	}
	return result;
}

interface EffectiveReplace {
	replace: GoReplace;
	baseDir: string;
}

function pickReplace(
	replaces: readonly EffectiveReplace[],
	modulePath: string,
	version: string,
): EffectiveReplace | null {
	let wildcard: EffectiveReplace | null = null;
	for (const entry of replaces) {
		if (entry.replace.oldPath !== modulePath) {
			continue;
		}
		if (entry.replace.oldVersion === version) {
			return entry;
		}
		if (entry.replace.oldVersion === null && wildcard === null) {
			wildcard = entry;
		}
	}
	return wildcard;
}

function isGoModPath(relativePath: string): boolean {
	if (path.posix.basename(relativePath) !== "go.mod") {
		return false;
	}
	return !isNoiseDirectory(relativePath);
}

function isGoWorkPath(relativePath: string): boolean {
	if (path.posix.basename(relativePath) !== "go.work") {
		return false;
	}
	return !isNoiseDirectory(relativePath);
}

export async function parseGo(
	context: DetectorContext,
): Promise<GoParseResult> {
	const edges: GraphEdge[] = [];
	const mods = new Map<string, ParsedGoMod>();
	const works = new Map<string, ParsedGoWork>();

	const modPaths = context.files.paths.filter(isGoModPath).sort(compareStrings);
	for (const relativePath of modPaths) {
		const dir = dirOf(relativePath);
		const text = await readOptionalText(context, relativePath, {
			warnOnBinary: true,
		});
		if (text === null) {
			continue;
		}
		try {
			mods.set(dir, parseGoModText(dir, text));
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (relativePath === "go.mod") {
				throw new Error(`malformed go.mod: ${message}`);
			}
			context.warn(`skipping malformed ${relativePath}: ${message}`);
		}
	}

	const workPaths = context.files.paths
		.filter(isGoWorkPath)
		.sort(compareStrings);
	for (const relativePath of workPaths) {
		const dir = dirOf(relativePath);
		const text = await readOptionalText(context, relativePath, {
			warnOnBinary: true,
		});
		if (text === null) {
			continue;
		}
		try {
			works.set(dir, parseGoWorkText(dir, text));
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			context.warn(`skipping malformed ${relativePath}: ${message}`);
		}
	}

	const moduleDirs = [...mods.keys()].sort(compareStrings);
	const workDirs = [...works.keys()].sort(compareStrings);
	const workspaceUses = new Map<string, string[]>();
	for (const workDir of workDirs) {
		const work = works.get(workDir);
		if (work === undefined) {
			continue;
		}
		const used: string[] = [];
		for (const rawUse of work.uses) {
			const resolved = resolveInsideDir(workDir, rawUse);
			if (resolved === null || !mods.has(resolved)) {
				context.warn(
					`unresolved go.work use "${rawUse}" in ${workDir === "." ? "go.work" : `${workDir}/go.work`}`,
				);
				continue;
			}
			used.push(resolved);
			addEdge(edges, workDir, resolved);
		}
		workspaceUses.set(workDir, uniqueSorted(used));
	}

	// Assign modules to the nearest ancestor go.work that uses them (or a
	// go.work sitting in the module directory itself).
	const memberWorkspace = new Map<string, string>();
	for (const dir of moduleDirs) {
		let chosen: string | null = null;
		for (const workDir of workDirs) {
			const used = workspaceUses.get(workDir) ?? [];
			const selfWorkspace = workDir === dir;
			if (!selfWorkspace && !used.includes(dir)) {
				continue;
			}
			if (
				workDir !== "." &&
				dir !== workDir &&
				!dir.startsWith(`${workDir}/`)
			) {
				continue;
			}
			if (chosen === null || workDir.length > chosen.length) {
				chosen = workDir;
			}
		}
		if (chosen !== null) {
			memberWorkspace.set(dir, chosen);
		}
	}

	const moduleByPath = new Map<string, string>();
	for (const dir of moduleDirs) {
		const mod = mods.get(dir);
		if (mod?.modulePath !== null && mod?.modulePath !== undefined) {
			if (!moduleByPath.has(mod.modulePath)) {
				moduleByPath.set(mod.modulePath, dir);
			}
		}
	}

	const workspaceModules = new Map<string, Set<string>>();
	for (const workDir of workDirs) {
		const set = new Set<string>(workspaceUses.get(workDir) ?? []);
		if (mods.has(workDir)) {
			set.add(workDir);
		}
		workspaceModules.set(workDir, set);
	}

	const factsByDir = new Map<string, GoModuleFacts>();
	for (const dir of moduleDirs) {
		const mod = mods.get(dir);
		if (mod === undefined) {
			continue;
		}
		const workDir = memberWorkspace.get(dir) ?? null;
		const work = workDir === null ? null : (works.get(workDir) ?? null);
		const workBase = workDir ?? dir;
		const effectiveReplaces: EffectiveReplace[] = [];
		if (work !== null) {
			for (const replace of work.replaces) {
				effectiveReplaces.push({ replace, baseDir: workBase });
			}
		}
		for (const replace of mod.replaces) {
			effectiveReplaces.push({ replace, baseDir: dir });
		}
		const workspaceSet =
			workDir === null ? null : (workspaceModules.get(workDir) ?? null);

		const runtime: Dependency[] = [];
		const internal: Dependency[] = [];
		for (const requirement of [...mod.requires].sort((left, right) =>
			compareStrings(left.module, right.module),
		)) {
			const replaced = pickReplace(
				effectiveReplaces,
				requirement.module,
				requirement.version,
			);
			let targetDir: string | null = null;
			let externalName = requirement.module;
			let externalSpecifier = requirement.version;
			if (replaced !== null) {
				if (isLocalReplacement(replaced.replace)) {
					const resolved = resolveInsideDir(
						replaced.baseDir,
						replaced.replace.newPath,
					);
					if (resolved !== null && resolved !== dir && mods.has(resolved)) {
						targetDir = resolved;
					} else if (resolved === dir) {
						targetDir = null;
						externalName = requirement.module;
					} else {
						externalName = requirement.module;
					}
				} else {
					externalName = replaced.replace.newPath;
					externalSpecifier =
						replaced.replace.newVersion ?? requirement.version;
				}
			}
			if (targetDir === null && replaced === null && workspaceSet !== null) {
				const candidateDir = moduleByPath.get(requirement.module);
				if (
					candidateDir !== undefined &&
					candidateDir !== dir &&
					workspaceSet.has(candidateDir)
				) {
					targetDir = candidateDir;
				}
			}
			if (targetDir !== null) {
				const targetModule =
					mods.get(targetDir)?.modulePath ?? requirement.module;
				internal.push({
					name: targetModule,
					specifier: requirement.version,
					basis: "declared",
				});
				addEdge(edges, dir, targetDir);
				continue;
			}
			runtime.push({
				name: externalName,
				specifier: externalSpecifier,
				scope: requirement.indirect ? "indirect" : "direct",
				basis: "declared",
			});
		}

		const internalSeen = new Set<string>();
		const dedupedInternal = internal
			.filter((dep) => {
				if (internalSeen.has(dep.name)) {
					return false;
				}
				internalSeen.add(dep.name);
				return true;
			})
			.sort((left, right) => compareStrings(left.name, right.name));
		const runtimeSeen = new Set<string>();
		const dedupedRuntime = runtime
			.filter((dep) => {
				if (runtimeSeen.has(dep.name)) {
					return false;
				}
				runtimeSeen.add(dep.name);
				return true;
			})
			.sort((left, right) => compareStrings(left.name, right.name));

		factsByDir.set(dir, {
			dir,
			modulePath: mod.modulePath,
			goVersion: mod.goVersion ?? work?.goVersion ?? null,
			toolchain: mod.toolchain ?? work?.toolchain ?? null,
			hasGoMod: true,
			isWorkspaceRoot: works.has(dir),
			isSynthesized: false,
			dependencies: {
				runtime: dedupedRuntime,
				dev: [],
				internal: dedupedInternal,
			},
			entrypoints: [],
		});
	}

	if (!factsByDir.has(".")) {
		const hasGoSource = context.files.paths.some(
			(relativePath) =>
				isGoSource(relativePath) &&
				!isNoiseDirectory(relativePath) &&
				!isDeniedBuildPath(relativePath),
		);
		if (factsByDir.size > 0 || hasGoSource) {
			factsByDir.set(".", {
				dir: ".",
				modulePath: null,
				goVersion: null,
				toolchain: null,
				hasGoMod: false,
				isWorkspaceRoot: works.has("."),
				isSynthesized: true,
				dependencies: { runtime: [], dev: [], internal: [] },
				entrypoints: [],
			});
		}
	}

	let workspaceRoot: string | null = null;
	if (works.has(".")) {
		workspaceRoot = ".";
	} else if (workDirs.length > 0) {
		workspaceRoot = workDirs[0] ?? null;
	}

	return {
		factsByDir,
		edges,
		workspaceRoot,
		hasGoMod: mods.size > 0,
		hasGoWork: works.size > 0,
	};
}
