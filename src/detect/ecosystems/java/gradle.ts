import path from "node:path";
import { parse as parseToml } from "smol-toml";
import type { Dependency, GraphEdge } from "../../../manifest/schema.ts";
import type { DetectorContext } from "../../registry.ts";
import {
	asString,
	type BuildParseResult,
	compareStrings,
	createBuildFacts,
	dirOf,
	getOrCreateFacts,
	isRecord,
	type JavaBuildFacts,
	readOptionalText,
	resolveInsideDir,
} from "./common.ts";

/**
 * Gradle text parser (Groovy and Kotlin DSL).
 *
 * Regex/text parsing only — Gradle is never executed. Parses
 * `settings.gradle[.kts]` includes, `build.gradle[.kts]` plugins,
 * configurations and dependencies (including `project(":x")` and platform
 * BOMs), and `gradle/libs.versions.toml` version catalogs. All Gradle-derived
 * facts carry `basis: "heuristic"`.
 */

interface CatalogLibrary {
	group: string;
	artifact: string;
	version: string | null;
}

interface CatalogPlugin {
	id: string;
	version: string | null;
}

interface GradleCatalog {
	versions: Map<string, string>;
	libraries: Map<string, CatalogLibrary>;
	plugins: Map<string, CatalogPlugin>;
}

function emptyCatalog(): GradleCatalog {
	return {
		versions: new Map(),
		libraries: new Map(),
		plugins: new Map(),
	};
}

function normalizeAlias(alias: string): string {
	return alias.replace(/[-_.]+/g, ".").toLowerCase();
}

function addCatalogKey<T>(map: Map<string, T>, alias: string, value: T): void {
	map.set(alias, value);
	map.set(normalizeAlias(alias), value);
}

function catalogLookup<T>(
	map: ReadonlyMap<string, T>,
	accessor: string,
): T | undefined {
	const exact = map.get(accessor);
	if (exact !== undefined) {
		return exact;
	}
	return map.get(accessor.toLowerCase()) ?? map.get(normalizeAlias(accessor));
}

function parseCoordinate(
	value: string,
): { group: string; artifact: string; version: string | null } | null {
	const parts = value.split(":");
	if (parts.length < 2) {
		return null;
	}
	const group = parts[0]?.trim() ?? "";
	const artifact = parts[1]?.trim() ?? "";
	if (group.length === 0 || artifact.length === 0) {
		return null;
	}
	const version = parts[2]?.trim() ?? "";
	return { group, artifact, version: version.length > 0 ? version : null };
}

function resolveCatalogVersion(
	raw: unknown,
	versions: ReadonlyMap<string, string>,
): string | null {
	if (typeof raw === "string") {
		const trimmed = raw.trim();
		return trimmed.length > 0 ? trimmed : null;
	}
	if (isRecord(raw)) {
		const ref = asString(raw.ref);
		if (ref !== null) {
			return versions.get(ref) ?? null;
		}
		const exact = asString(raw.version);
		if (exact !== null) {
			return exact;
		}
	}
	if (typeof raw === "number") {
		return String(raw);
	}
	return null;
}

function parseCatalogEntry(
	value: unknown,
	versions: ReadonlyMap<string, string>,
): CatalogLibrary | null {
	if (typeof value === "string") {
		const parsed = parseCoordinate(value);
		if (parsed === null) {
			return null;
		}
		return parsed;
	}
	if (!isRecord(value)) {
		return null;
	}
	const moduleValue = asString(value.module);
	let group: string | null = null;
	let artifact: string | null = null;
	if (moduleValue !== null) {
		const parsed = parseCoordinate(moduleValue);
		if (parsed !== null) {
			group = parsed.group;
			artifact = parsed.artifact;
		}
	}
	if (group === null || artifact === null) {
		group = asString(value.group) ?? group;
		artifact = asString(value.name) ?? artifact;
	}
	if (group === null || artifact === null) {
		return null;
	}
	const version =
		resolveCatalogVersion(value.version, versions) ??
		asString(value.version) ??
		null;
	return { group, artifact, version };
}

function parseCatalogPlugin(
	value: unknown,
	versions: ReadonlyMap<string, string>,
): CatalogPlugin | null {
	if (typeof value === "string") {
		const parts = value.split(":");
		const id = parts[0]?.trim() ?? "";
		if (id.length === 0) {
			return null;
		}
		const version = parts[1]?.trim() ?? "";
		return { id, version: version.length > 0 ? version : null };
	}
	if (!isRecord(value)) {
		return null;
	}
	const id = asString(value.id);
	if (id === null) {
		return null;
	}
	return {
		id,
		version:
			resolveCatalogVersion(value.version, versions) ?? asString(value.version),
	};
}

async function readCatalog(context: DetectorContext): Promise<GradleCatalog> {
	const catalog = emptyCatalog();
	const relativePath = "gradle/libs.versions.toml";
	if (!context.files.has(relativePath)) {
		return catalog;
	}
	const text = await readOptionalText(context, relativePath, {
		warnOnBinary: true,
	});
	if (text === null) {
		return catalog;
	}
	let parsed: unknown;
	try {
		parsed = parseToml(text);
	} catch {
		context.warn(
			`skipping malformed ${relativePath}: invalid TOML version catalog`,
		);
		return catalog;
	}
	if (!isRecord(parsed)) {
		context.warn(`skipping malformed ${relativePath}: expected a TOML table`);
		return catalog;
	}

	if (isRecord(parsed.versions)) {
		for (const [key, value] of Object.entries(parsed.versions)) {
			if (typeof value === "string") {
				catalog.versions.set(key, value);
			} else if (typeof value === "number" || typeof value === "boolean") {
				catalog.versions.set(key, String(value));
			}
		}
	}
	if (isRecord(parsed.libraries)) {
		for (const [alias, value] of Object.entries(parsed.libraries)) {
			const entry = parseCatalogEntry(value, catalog.versions);
			if (entry !== null) {
				addCatalogKey(catalog.libraries, alias, entry);
			}
		}
	}
	if (isRecord(parsed.plugins)) {
		for (const [alias, value] of Object.entries(parsed.plugins)) {
			const entry = parseCatalogPlugin(value, catalog.versions);
			if (entry !== null) {
				addCatalogKey(catalog.plugins, alias, entry);
			}
		}
	}
	return catalog;
}

interface SettingsParseResult {
	dir: string;
	rootName: string | null;
	includes: string[];
	projectDirs: Map<string, string>;
}

function normalizeProjectPath(value: string): string {
	const trimmed = value.trim();
	if (trimmed.startsWith(":")) {
		return trimmed;
	}
	return `:${trimmed}`;
}

function projectPathToSubdir(projectPath: string): string {
	return projectPath.replace(/^:+/, "").split(":").join("/");
}

function parseSettingsText(text: string, dir: string): SettingsParseResult {
	const rootNameMatch = /\brootProject\s*\.\s*name\s*=\s*["']([^"']+)["']/.exec(
		text,
	);
	const rootName = rootNameMatch?.[1]?.trim() ?? null;

	const includes: string[] = [];
	const seen = new Set<string>();
	const addInclude = (value: string) => {
		const normalized = normalizeProjectPath(value);
		if (normalized === ":" || seen.has(normalized)) {
			return;
		}
		seen.add(normalized);
		includes.push(normalized);
	};

	for (const match of text.matchAll(/\binclude\s*\(([\s\S]*?)\)/g)) {
		const body = match[1] ?? "";
		for (const stringMatch of body.matchAll(/["']([^"']+)["']/g)) {
			const value = stringMatch[1];
			if (value !== undefined) {
				addInclude(value);
			}
		}
	}
	for (const line of text.split(/\r?\n/)) {
		const match = /^\s*include\s+(.+)$/.exec(line);
		if (match === null) {
			continue;
		}
		const body = match[1] ?? "";
		if (body.trimStart().startsWith("(")) {
			continue;
		}
		for (const stringMatch of body.matchAll(/["']([^"']+)["']/g)) {
			const value = stringMatch[1];
			if (value !== undefined) {
				addInclude(value);
			}
		}
	}

	const projectDirs = new Map<string, string>();
	for (const match of text.matchAll(
		/\bproject\s*\(\s*["'](:[^"']+)["']\s*\)\s*\.\s*projectDir\s*=\s*file\s*\(\s*["']([^"']+)["']\s*\)/g,
	)) {
		const projectPath = match[1];
		const customDir = match[2];
		if (projectPath === undefined || customDir === undefined) {
			continue;
		}
		const resolved = resolveInsideDir(dir, customDir);
		if (resolved !== null) {
			projectDirs.set(normalizeProjectPath(projectPath), resolved);
		}
	}

	return { dir, rootName, includes, projectDirs };
}

const CONFIGURATION_PATTERN =
	/^(?:[a-z][A-Za-z0-9]*)?(?:Implementation|Api|CompileOnly|CompileOnlyApi|RuntimeOnly|AnnotationProcessor|Kapt|Ksp|Classpath)$/;

const EXPLICIT_CONFIGURATIONS = new Set([
	"implementation",
	"api",
	"compileOnly",
	"compileOnlyApi",
	"runtimeOnly",
	"annotationProcessor",
	"kapt",
	"ksp",
	"developmentOnly",
	"classpath",
	"providedCompile",
	"providedRuntime",
]);

function isGradleConfiguration(value: string): boolean {
	return (
		EXPLICIT_CONFIGURATIONS.has(value) || CONFIGURATION_PATTERN.test(value)
	);
}

function isDevConfiguration(value: string): boolean {
	return value.toLowerCase().includes("test");
}

function normalizeJavaVersion(raw: string): string | null {
	const trimmed = raw.trim().replace(/^["']|["']$/g, "");
	if (trimmed.length === 0) {
		return null;
	}
	const withUnderscore = /^(\d+)_(\d+)$/.exec(trimmed);
	if (withUnderscore !== null) {
		return `${withUnderscore[1]}.${withUnderscore[2]}`;
	}
	if (/^\d+$/.test(trimmed)) {
		return trimmed;
	}
	const version = /VERSION_(\d+)(?:_(\d+))?/.exec(trimmed);
	if (version !== null) {
		return version[2] === undefined
			? `${version[1]}`
			: `${version[1]}.${version[2]}`;
	}
	return null;
}

function detectJavaVersionFromText(text: string): string | null {
	const candidates: Array<string | null> = [];
	for (const match of text.matchAll(
		/JavaLanguageVersion\s*\.\s*of\s*\(\s*["']?(\d+)["']?\s*\)/g,
	)) {
		candidates.push(match[1] ?? null);
	}
	for (const match of text.matchAll(
		/(?:jvmToolchain|jvmTarget)\s*(?:\(\s*|=\s*)["']?(\d+(?:_\d+)?)["']?\s*\)?/g,
	)) {
		candidates.push(normalizeJavaVersion(match[1] ?? ""));
	}
	for (const match of text.matchAll(
		/(?:sourceCompatibility|targetCompatibility)\s*=\s*([^\s;]+)/g,
	)) {
		candidates.push(normalizeJavaVersion(match[1] ?? ""));
	}
	for (const match of text.matchAll(/languageVersion\s*=\s*([^\s;]+)/g)) {
		candidates.push(normalizeJavaVersion(match[1] ?? ""));
	}
	for (const candidate of candidates) {
		if (candidate !== null) {
			return candidate;
		}
	}
	return null;
}

interface PendingProjectDependency {
	fromDir: string;
	projectPath: string;
	source: string;
}

interface BuildFileParseResult {
	plugins: Map<string, string | null>;
	dependencies: Array<{
		config: string;
		coordinate: string;
		version: string | null;
		fromCatalog: boolean;
	}>;
	projectDependencies: PendingProjectDependency[];
	platforms: Array<{ coordinate: string; version: string | null }>;
	warnedAliases: string[];
	javaVersion: string | null;
}

function parseBuildFileText(
	text: string,
	relativePath: string,
	dir: string,
	catalog: GradleCatalog,
): BuildFileParseResult {
	const plugins = new Map<string, string | null>();
	const dependencies: BuildFileParseResult["dependencies"] = [];
	const projectDependencies: PendingProjectDependency[] = [];
	const platforms: BuildFileParseResult["platforms"] = [];
	const warnedAliases: string[] = [];

	const resolveVersionAccessor = (raw: string): string | null => {
		const alias = raw.replace(/\.get\(\)$/g, "");
		return catalog.versions.get(alias) ?? null;
	};
	const recordPlugin = (id: string, version: string | null) => {
		if (!plugins.has(id)) {
			plugins.set(id, version);
		}
	};
	const isApplyFalse = (match: RegExpMatchArray): boolean => {
		const start = (match.index ?? 0) + match[0].length;
		const lineEnd = text.indexOf("\n", start);
		const rest = text.slice(start, lineEnd === -1 ? text.length : lineEnd);
		return /\bapply\s+false\b/.test(rest);
	};

	// Plugins block / plugin declarations.
	for (const match of text.matchAll(
		/\balias\s*\(\s*libs\s*\.\s*plugins\s*\.\s*([A-Za-z0-9_.]+)\s*\)/g,
	)) {
		if (isApplyFalse(match)) {
			continue;
		}
		const alias = match[1];
		if (alias === undefined) {
			continue;
		}
		const entry = catalogLookup(catalog.plugins, alias);
		if (entry === undefined) {
			warnedAliases.push(`libs.plugins.${alias}`);
			continue;
		}
		recordPlugin(entry.id, entry.version);
	}
	for (const match of text.matchAll(
		/\bid\s*\(\s*["']([^"']+)["']\s*\)\s*version\s*\(\s*libs\s*\.\s*versions\s*\.\s*([A-Za-z0-9_.]+)\s*\.\s*get\s*\(\s*\)\s*\)/g,
	)) {
		if (isApplyFalse(match)) {
			continue;
		}
		const id = match[1];
		const key = match[2];
		if (id !== undefined && key !== undefined) {
			recordPlugin(id, resolveVersionAccessor(key));
		}
	}
	for (const match of text.matchAll(
		/\bid\s*\(\s*["']([^"']+)["']\s*\)\s*version\s+libs\s*\.\s*versions\s*\.\s*([A-Za-z0-9_.]+)\s*\.\s*get\s*\(\s*\)/g,
	)) {
		const id = match[1];
		const key = match[2];
		if (id !== undefined && key !== undefined) {
			recordPlugin(id, resolveVersionAccessor(key));
		}
	}
	for (const match of text.matchAll(
		/\bid\s*\(\s*["']([^"']+)["']\s*\)\s*version\s*["']([^"']+)["']/g,
	)) {
		if (isApplyFalse(match)) {
			continue;
		}
		const id = match[1];
		const version = match[2];
		if (id !== undefined && version !== undefined) {
			recordPlugin(id, version.trim());
		}
	}
	for (const match of text.matchAll(
		/\bid\s+["']([^"']+)["']\s+version\s+["']([^"']+)["']/g,
	)) {
		if (isApplyFalse(match)) {
			continue;
		}
		const id = match[1];
		const version = match[2];
		if (id !== undefined && version !== undefined) {
			recordPlugin(id, version.trim());
		}
	}
	for (const match of text.matchAll(
		/\bkotlin\s*\(\s*["']([^"']+)["']\s*\)\s*version\s*["']([^"']+)["']/g,
	)) {
		if (isApplyFalse(match)) {
			continue;
		}
		const id = match[1];
		const version = match[2];
		if (id !== undefined && version !== undefined) {
			recordPlugin(
				id.includes(".") ? id : `org.jetbrains.kotlin.${id}`,
				version.trim(),
			);
		}
	}
	for (const match of text.matchAll(
		/\bid\s*\(\s*["']([^"']+)["']\s*\)(?!\s*version)/g,
	)) {
		if (isApplyFalse(match)) {
			continue;
		}
		const id = match[1];
		if (id !== undefined) {
			recordPlugin(id, null);
		}
	}
	for (const match of text.matchAll(
		/\bkotlin\s*\(\s*["']([^"']+)["']\s*\)(?!\s*version)/g,
	)) {
		if (isApplyFalse(match)) {
			continue;
		}
		const id = match[1];
		if (id !== undefined) {
			recordPlugin(id.includes(".") ? id : `org.jetbrains.kotlin.${id}`, null);
		}
	}

	const parenLinePattern =
		/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*(.+?)\s*\)\s*\{?\s*$/;
	const spaceLinePattern = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s+(.+?)\s*\{?\s*$/;
	for (const line of text.split(/\r?\n/)) {
		const match = parenLinePattern.exec(line) ?? spaceLinePattern.exec(line);
		if (match === null) {
			continue;
		}
		const configuration = match[1];
		const rest = match[2];
		if (configuration === undefined || rest === undefined) {
			continue;
		}
		if (!isGradleConfiguration(configuration)) {
			continue;
		}
		const trimmedRest = rest.trim();
		if (
			trimmedRest.startsWith("files(") ||
			trimmedRest.startsWith("fileTree(") ||
			trimmedRest.startsWith("file(")
		) {
			continue;
		}

		const projectMatch =
			/\bproject\s*\(\s*["']([^"']+)["']\s*\)/.exec(trimmedRest) ??
			/\bproject\s*\(\s*path\s*[:=]\s*["']([^"']+)["']\s*\)/.exec(trimmedRest);
		if (projectMatch !== null) {
			const projectPath = projectMatch[1];
			if (projectPath !== undefined) {
				projectDependencies.push({
					fromDir: dir,
					projectPath: normalizeProjectPath(projectPath),
					source: relativePath,
				});
				continue;
			}
		}

		const platformMatch =
			/\b(?:enforcedPlatform|platform)\s*\(\s*(?:["']([^"']+)["']|libs\s*\.\s*([A-Za-z0-9_.]+)\s*(?:\.\s*get\s*\(\s*\))?)\s*\)/.exec(
				trimmedRest,
			);
		if (platformMatch !== null) {
			const literal = platformMatch[1];
			const accessor = platformMatch[2];
			if (literal !== undefined) {
				const coordinate = parseCoordinate(literal);
				if (coordinate !== null) {
					platforms.push({
						coordinate: `${coordinate.group}:${coordinate.artifact}`,
						version: coordinate.version,
					});
				}
			} else if (accessor !== undefined) {
				const entry = catalogLookup(catalog.libraries, accessor);
				if (entry === undefined) {
					warnedAliases.push(`libs.${accessor}`);
				} else {
					platforms.push({
						coordinate: `${entry.group}:${entry.artifact}`,
						version: entry.version,
					});
				}
			}
			continue;
		}

		const libsMatch = /\blibs\s*\.\s*([A-Za-z0-9_.]+)/.exec(trimmedRest);
		if (libsMatch !== null) {
			const accessorRaw = libsMatch[1] ?? "";
			if (
				accessorRaw.startsWith("versions.") ||
				accessorRaw.startsWith("plugins.")
			) {
				continue;
			}
			const accessor = accessorRaw.replace(/\.get\(\)$/g, "");
			const entry = catalogLookup(catalog.libraries, accessor);
			if (entry === undefined) {
				warnedAliases.push(`libs.${accessor}`);
				continue;
			}
			dependencies.push({
				config: configuration,
				coordinate: `${entry.group}:${entry.artifact}`,
				version: entry.version,
				fromCatalog: true,
			});
			continue;
		}

		const groupMatch = /\bgroup\s*:\s*["']([^"']+)["']/.exec(trimmedRest);
		const nameMatch = /\bname\s*:\s*["']([^"']+)["']/.exec(trimmedRest);
		if (groupMatch !== null && nameMatch !== null) {
			const versionMatch = /\bversion\s*:\s*["']([^"']+)["']/.exec(trimmedRest);
			dependencies.push({
				config: configuration,
				coordinate: `${groupMatch[1]}:${nameMatch[1]}`,
				version: versionMatch?.[1]?.trim() ?? null,
				fromCatalog: false,
			});
			continue;
		}

		const literalMatch = /["']([^"']+)["']/.exec(trimmedRest);
		if (literalMatch !== null) {
			const coordinate = parseCoordinate(literalMatch[1] ?? "");
			if (coordinate !== null) {
				dependencies.push({
					config: configuration,
					coordinate: `${coordinate.group}:${coordinate.artifact}`,
					version: coordinate.version,
					fromCatalog: false,
				});
			}
		}
	}

	return {
		plugins,
		dependencies,
		projectDependencies,
		platforms,
		warnedAliases,
		javaVersion: detectJavaVersionFromText(text),
	};
}

function hasAnyFileUnder(context: DetectorContext, dir: string): boolean {
	if (dir === ".") {
		return context.files.paths.length > 0;
	}
	const prefix = `${dir}/`;
	return context.files.paths.some((relativePath) =>
		relativePath.startsWith(prefix),
	);
}

function mergeFactsAggregate(
	factsByDir: Map<string, JavaBuildFacts>,
	dir: string,
	rootName: string | null,
): JavaBuildFacts {
	const facts = getOrCreateFacts(factsByDir, dir);
	facts.gradle = true;
	if (rootName !== null && facts.name === null) {
		facts.name = rootName;
	}
	return facts;
}

function mergeDependencies(
	target: JavaBuildFacts["dependencies"],
	source: JavaBuildFacts["dependencies"],
): void {
	target.runtime.push(...source.runtime);
	target.dev.push(...source.dev);
	target.internal.push(...source.internal);
}

function sortDedupeDependencies(items: readonly Dependency[]): Dependency[] {
	const byName = new Map<string, Dependency>();
	for (const item of items) {
		if (!byName.has(item.name)) {
			byName.set(item.name, item);
		}
	}
	return [...byName.values()].sort((left, right) =>
		compareStrings(left.name, right.name),
	);
}

export async function parseGradle(
	context: DetectorContext,
): Promise<BuildParseResult> {
	const settingsPaths = context.files.paths.filter((relativePath) => {
		const basename = path.posix.basename(relativePath);
		return basename === "settings.gradle" || basename === "settings.gradle.kts";
	});
	const buildPaths = context.files.paths.filter((relativePath) => {
		const basename = path.posix.basename(relativePath);
		return basename === "build.gradle" || basename === "build.gradle.kts";
	});
	const factsByDir = new Map<string, JavaBuildFacts>();
	const edges: GraphEdge[] = [];
	if (settingsPaths.length === 0 && buildPaths.length === 0) {
		return { factsByDir, edges };
	}

	const catalog = await readCatalog(context);
	const projectDirs = new Map<string, string>();
	const settingsResults: SettingsParseResult[] = [];

	for (const relativePath of settingsPaths) {
		const text = await readOptionalText(context, relativePath, {
			warnOnBinary: true,
		});
		if (text === null) {
			continue;
		}
		const dir = dirOf(relativePath);
		const parsed = parseSettingsText(text, dir);
		settingsResults.push(parsed);
		for (const [projectPath, customDir] of parsed.projectDirs) {
			projectDirs.set(projectPath, customDir);
		}
		for (const projectPath of parsed.includes) {
			if (!projectDirs.has(projectPath)) {
				const subdir = projectPathToSubdir(projectPath);
				const resolved = resolveInsideDir(dir, subdir);
				if (resolved !== null) {
					projectDirs.set(projectPath, resolved);
				}
			}
		}
	}

	const knownDirs = new Set<string>();
	for (const relativePath of settingsPaths) {
		knownDirs.add(dirOf(relativePath));
	}
	for (const relativePath of buildPaths) {
		knownDirs.add(dirOf(relativePath));
	}

	// Settings components + include edges.
	for (const settings of settingsResults) {
		const facts = mergeFactsAggregate(
			factsByDir,
			settings.dir,
			settings.rootName,
		);
		for (const projectPath of settings.includes) {
			const targetDir = projectDirs.get(projectPath) ?? null;
			if (
				targetDir === null ||
				(!knownDirs.has(targetDir) && !hasAnyFileUnder(context, targetDir))
			) {
				context.warn(
					`unresolved Gradle include "${projectPath}" in settings for ${settings.dir === "." ? "." : settings.dir}`,
				);
				continue;
			}
			facts.aggregator = true;
			knownDirs.add(targetDir);
			edges.push({ from: settings.dir, to: targetDir, type: "workspace" });
			const existing = factsByDir.get(targetDir);
			if (existing === undefined) {
				mergeFactsAggregate(factsByDir, targetDir, null);
				const created = factsByDir.get(targetDir);
				if (created !== undefined && created.name === null) {
					created.name = projectPath.split(":").filter(Boolean).pop() ?? null;
				}
			}
		}
	}
	for (const settings of settingsResults) {
		const facts = factsByDir.get(settings.dir);
		if (facts !== undefined && facts.name === null) {
			facts.name = settings.rootName;
		}
	}

	const baseSettingsDirs = settingsResults.map((settings) => settings.dir);
	const fallbackSettingsDir = baseSettingsDirs.includes(".")
		? "."
		: (baseSettingsDirs[0] ?? ".");

	for (const relativePath of buildPaths) {
		const text = await readOptionalText(context, relativePath, {
			warnOnBinary: true,
		});
		if (text === null) {
			continue;
		}
		const dir = dirOf(relativePath);
		const parsed = parseBuildFileText(text, relativePath, dir, catalog);

		for (const alias of parsed.warnedAliases) {
			context.warn(
				`unresolved Gradle version catalog reference "${alias}" in ${relativePath}`,
			);
		}

		const facts = mergeFactsAggregate(factsByDir, dir, null);
		if (facts.name === null) {
			facts.name = path.posix.basename(dir === "." ? context.root : dir);
		}

		const hasDependencyManagementPlugin = [...parsed.plugins.keys()].some(
			(id) => id === "io.spring.dependency-management",
		);
		let bootPluginVersion: string | null = null;
		let bootPlatformVersion: string | null = null;
		let kotlinPluginVersion: string | null = null;
		let hasKotlinPlugin = false;
		for (const [id, version] of parsed.plugins) {
			if (id === "org.springframework.boot") {
				facts.hasSpringBootPlugin = true;
				if (version !== null) {
					bootPluginVersion = version;
				}
			}
			if (id.startsWith("org.jetbrains.kotlin")) {
				hasKotlinPlugin = true;
				if (version !== null) {
					kotlinPluginVersion = version;
				}
			}
		}
		for (const platform of parsed.platforms) {
			if (
				platform.coordinate ===
					"org.springframework.boot:spring-boot-dependencies" &&
				platform.version !== null
			) {
				bootPlatformVersion = platform.version;
			}
		}
		facts.springBootVersion ??=
			bootPluginVersion ?? bootPlatformVersion ?? null;
		if (kotlinPluginVersion !== null) {
			facts.kotlinVersion ??= kotlinPluginVersion;
		} else if (hasKotlinPlugin) {
			facts.kotlinVersion ??=
				catalog.versions.get("kotlin") ??
				catalog.versions.get("kotlin-version") ??
				null;
		}
		if (facts.javaVersion === null && parsed.javaVersion !== null) {
			facts.javaVersion = parsed.javaVersion;
		}

		const hasManagedSource =
			parsed.platforms.length > 0 ||
			parsed.plugins.has("org.springframework.boot") ||
			hasDependencyManagementPlugin;

		const contribution = createBuildFacts(dir, {
			dependencies: { runtime: [], dev: [], internal: [] },
		});
		const internalNames = new Set<string>();
		for (const dep of parsed.dependencies) {
			const managed = dep.version === null && hasManagedSource;
			const specifier =
				dep.version === null ? null : context.redact(dep.version);
			const dependency: Dependency = {
				name: dep.coordinate,
				specifier,
				resolved: null,
				scope: context.redact(dep.config),
				managed,
				basis: "heuristic",
			};
			if (isDevConfiguration(dep.config)) {
				contribution.dependencies.dev.push(dependency);
			} else {
				contribution.dependencies.runtime.push(dependency);
			}
		}
		for (const projectDep of parsed.projectDependencies) {
			let targetDir = projectDirs.get(projectDep.projectPath) ?? null;
			if (targetDir === null) {
				const subdir = projectPathToSubdir(projectDep.projectPath);
				const resolved = resolveInsideDir(fallbackSettingsDir, subdir);
				if (resolved !== null && knownDirs.has(resolved)) {
					targetDir = resolved;
				}
			}
			if (
				targetDir === null ||
				(!knownDirs.has(targetDir) && !hasAnyFileUnder(context, targetDir))
			) {
				context.warn(
					`unresolved Gradle project dependency "${projectDep.projectPath}" in ${projectDep.source}`,
				);
				continue;
			}
			if (internalNames.has(projectDep.projectPath)) {
				continue;
			}
			internalNames.add(projectDep.projectPath);
			contribution.dependencies.internal.push({
				name: projectDep.projectPath,
				specifier: null,
				basis: "heuristic",
			});
			edges.push({
				from: dir,
				to: targetDir,
				type: "workspace",
			});
		}

		mergeDependencies(facts.dependencies, contribution.dependencies);
		if (parsed.plugins.size > 0 || parsed.dependencies.length > 0) {
			facts.gradle = true;
		}
	}

	for (const facts of factsByDir.values()) {
		facts.gradle = true;
		facts.dependencies.runtime = sortDedupeDependencies(
			facts.dependencies.runtime,
		);
		facts.dependencies.dev = sortDedupeDependencies(facts.dependencies.dev);
		facts.dependencies.internal = sortDedupeDependencies(
			facts.dependencies.internal,
		);
	}

	return { factsByDir, edges };
}
