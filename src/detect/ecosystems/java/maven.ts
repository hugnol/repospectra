import path from "node:path";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import type { Dependency, GraphEdge } from "../../../manifest/schema.ts";
import { isAbsolutePath } from "../../../util/paths.ts";
import type { DetectorContext } from "../../registry.ts";
import {
	asArray,
	type BuildParseResult,
	compareStrings,
	createBuildFacts,
	dirOf,
	type JavaBuildFacts,
	readOptionalText,
	resolveInsideDir,
} from "./common.ts";

/**
 * Maven `pom.xml` parser.
 *
 * Parses parent/properties/modules/scopes/`dependencyManagement` and
 * interpolates `${...}` deterministically from project/parent properties.
 * Malformed POMs warn and are skipped. No network or build tool execution:
 * dependency versions stay `resolved: null`; BOM/parent-managed versions are
 * marked `managed: true`. Only dependencies active by default are read;
 * non-default Maven profiles warn and are ignored.
 */

interface RawDependency {
	groupId: string | null;
	artifactId: string | null;
	version: string | null;
	scope: string | null;
	type: string | null;
}

interface RawPlugin {
	groupId: string | null;
	artifactId: string | null;
	version: string | null;
	configuration: unknown;
}

interface RawParent {
	groupId: string | null;
	artifactId: string | null;
	version: string | null;
	relativePath: string | null;
}

interface RawPom {
	relativePath: string;
	dir: string;
	parent: RawParent | null;
	groupId: string | null;
	artifactId: string | null;
	version: string | null;
	packaging: string | null;
	properties: Record<string, string>;
	dependencyManagement: RawDependency[];
	dependencies: RawDependency[];
	plugins: RawPlugin[];
	modules: string[];
}

interface EffectivePom {
	raw: RawPom;
	groupId: string | null;
	artifactId: string | null;
	version: string | null;
	templates: Record<string, string>;
	builtins: Record<string, string>;
	resolvedProps: Map<string, string>;
	dependencyManagement: RawDependency[];
	dependencies: RawDependency[];
	plugins: RawPlugin[];
	externalParent: RawParent | null;
}

const XML_PARSER = new XMLParser({
	ignoreAttributes: false,
	removeNSPrefix: true,
	parseTagValue: false,
	trimValues: true,
	processEntities: false,
	allowBooleanAttributes: false,
});

function elementText(value: unknown): string | null {
	if (typeof value === "string") {
		return value.trim();
	}
	if (typeof value === "number") {
		return String(value);
	}
	if (typeof value === "object" && value !== null) {
		const text = (value as Record<string, unknown>)["#text"];
		if (typeof text === "string" || typeof text === "number") {
			return String(text).trim();
		}
	}
	return null;
}

function recordOf(value: unknown): Record<string, unknown> | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return null;
	}
	return value as Record<string, unknown>;
}

function nonEmpty(value: string | null): string | null {
	if (value === null) {
		return null;
	}
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

function parseRawDependency(value: unknown): RawDependency | null {
	const record = recordOf(value);
	if (record === null) {
		return null;
	}
	const groupId = nonEmpty(elementText(record.groupId));
	const artifactId = nonEmpty(elementText(record.artifactId));
	if (artifactId === null) {
		return null;
	}
	return {
		groupId,
		artifactId,
		version: nonEmpty(elementText(record.version)),
		scope: nonEmpty(elementText(record.scope)),
		type: nonEmpty(elementText(record.type)),
	};
}

function parseDependencies(container: unknown): RawDependency[] {
	const record = recordOf(container);
	if (record === null) {
		return [];
	}
	const result: RawDependency[] = [];
	for (const item of asArray(record.dependency)) {
		const parsed = parseRawDependency(item);
		if (parsed !== null) {
			result.push(parsed);
		}
	}
	return result;
}

function parsePlugins(container: unknown): RawPlugin[] {
	const record = recordOf(container);
	if (record === null) {
		return [];
	}
	const result: RawPlugin[] = [];
	for (const item of asArray(record.plugin)) {
		const plugin = recordOf(item);
		if (plugin === null) {
			continue;
		}
		const artifactId = nonEmpty(elementText(plugin.artifactId));
		if (artifactId === null) {
			continue;
		}
		result.push({
			groupId: nonEmpty(elementText(plugin.groupId)),
			artifactId,
			version: nonEmpty(elementText(plugin.version)),
			configuration: plugin.configuration,
		});
	}
	return result;
}

function parseProperties(container: unknown): Record<string, string> {
	const record = recordOf(container);
	if (record === null) {
		return {};
	}
	const properties: Record<string, string> = {};
	for (const key of Object.keys(record).sort(compareStrings)) {
		if (key === "#text" || key.startsWith("@_")) {
			continue;
		}
		const value = elementText(record[key]);
		if (value !== null) {
			properties[key] = value;
		}
	}
	return properties;
}

function parseModules(container: unknown): string[] {
	const record = recordOf(container);
	if (record === null) {
		return [];
	}
	const modules: string[] = [];
	for (const item of asArray(record.module)) {
		const text = nonEmpty(elementText(item));
		if (text !== null) {
			modules.push(text);
		}
	}
	return modules;
}

function parseParent(value: unknown): RawParent | null {
	const record = recordOf(value);
	if (record === null) {
		return null;
	}
	const relativePathPresent = "relativePath" in record;
	const relativePath = relativePathPresent
		? (elementText(record.relativePath) ?? "")
		: null;
	return {
		groupId: nonEmpty(elementText(record.groupId)),
		artifactId: nonEmpty(elementText(record.artifactId)),
		version: nonEmpty(elementText(record.version)),
		relativePath,
	};
}

function parsePom(
	text: string,
	relativePath: string,
	context: DetectorContext,
): RawPom | null {
	const validation = XMLValidator.validate(text);
	if (validation !== true) {
		context.warn(
			`skipping malformed ${relativePath}: invalid XML (${validation.err.msg}, line ${validation.err.line})`,
		);
		return null;
	}
	let parsed: unknown;
	try {
		parsed = XML_PARSER.parse(text);
	} catch {
		context.warn(`skipping malformed ${relativePath}: XML could not be parsed`);
		return null;
	}
	const root = recordOf(parsed);
	const project = recordOf(root?.project);
	if (project === null) {
		context.warn(`skipping malformed ${relativePath}: missing project element`);
		return null;
	}

	const parent = parseParent(project.parent);
	const build = recordOf(project.build);
	const pluginManagement = recordOf(build?.pluginManagement);
	const plugins = [
		...parsePlugins(build?.plugins),
		...parsePlugins(pluginManagement?.plugins),
	];
	const dependencyManagement = parseDependencies(
		recordOf(project.dependencyManagement)?.dependencies,
	);
	const dependencies = parseDependencies(project.dependencies);
	const modules = parseModules(project.modules);

	const properties = { ...parseProperties(project.properties) };

	const profilesRecord = recordOf(project.profiles);
	for (const profileValue of asArray(profilesRecord?.profile)) {
		const profile = recordOf(profileValue);
		if (profile === null) {
			continue;
		}
		const id = nonEmpty(elementText(profile.id)) ?? "profile";
		const activation = recordOf(profile.activation);
		const activeByDefault =
			nonEmpty(elementText(activation?.activeByDefault))?.toLowerCase() ===
			"true";
		if (!activeByDefault) {
			context.warn(
				`ignoring non-default Maven profile "${id}" in ${relativePath}`,
			);
			continue;
		}
		Object.assign(properties, parseProperties(profile.properties));
		dependencyManagement.push(
			...parseDependencies(
				recordOf(profile.dependencyManagement)?.dependencies,
			),
		);
		dependencies.push(...parseDependencies(profile.dependencies));
		modules.push(...parseModules(profile.modules));
		const profileBuild = recordOf(profile.build);
		const profilePluginManagement = recordOf(profileBuild?.pluginManagement);
		plugins.push(
			...parsePlugins(profileBuild?.plugins),
			...parsePlugins(profilePluginManagement?.plugins),
		);
	}

	return {
		relativePath,
		dir: dirOf(relativePath),
		parent,
		groupId: nonEmpty(elementText(project.groupId)),
		artifactId: nonEmpty(elementText(project.artifactId)),
		version: nonEmpty(elementText(project.version)),
		packaging: nonEmpty(elementText(project.packaging)),
		properties,
		dependencyManagement,
		dependencies,
		plugins,
		modules,
	};
}

function resolveTemplate(
	template: string,
	props: Readonly<Record<string, string>>,
	builtins: Readonly<Record<string, string>>,
): string {
	let value = template;
	for (let depth = 0; depth < 10; depth += 1) {
		let changed = false;
		const next = value.replace(/\$\{([^{}]+)\}/g, (match, rawKey: string) => {
			const key = rawKey.trim();
			if (Object.hasOwn(builtins, key)) {
				changed = true;
				return builtins[key] ?? "";
			}
			if (Object.hasOwn(props, key)) {
				changed = true;
				return props[key] ?? "";
			}
			return match;
		});
		if (!changed || next === value) {
			value = next;
			break;
		}
		value = next;
	}
	return value.trim();
}

function parentPomPath(
	currentPomPath: string,
	relativePath: string,
): string | null {
	const base = path.posix.dirname(currentPomPath);
	const joined = path.posix.normalize(
		base === "." ? relativePath : path.posix.join(base, relativePath),
	);
	if (
		joined.length === 0 ||
		joined === ".." ||
		joined.startsWith("../") ||
		isAbsolutePath(joined)
	) {
		return null;
	}
	return joined;
}

function findInternalParent(
	raw: RawPom,
	byPath: ReadonlyMap<string, RawPom>,
	byCoordinate: ReadonlyMap<string, RawPom[]>,
): RawPom | null {
	const parent = raw.parent;
	if (parent === null) {
		return null;
	}
	if (parent.relativePath !== "") {
		const relative = parent.relativePath ?? "../pom.xml";
		const candidatePath = parentPomPath(raw.relativePath, relative);
		if (candidatePath !== null) {
			const candidate = byPath.get(candidatePath);
			if (
				candidate !== undefined &&
				(parent.artifactId === null ||
					candidate.artifactId === parent.artifactId)
			) {
				return candidate;
			}
		}
	}
	if (parent.groupId !== null && parent.artifactId !== null) {
		const matches = byCoordinate.get(`${parent.groupId}:${parent.artifactId}`);
		if (matches !== undefined && matches.length === 1) {
			return matches[0] ?? null;
		}
	}
	return null;
}

function resolveEffectivePoms(
	rawPoms: readonly RawPom[],
	context: DetectorContext,
): Map<string, EffectivePom> {
	const byPath = new Map<string, RawPom>();
	const byCoordinate = new Map<string, RawPom[]>();
	for (const raw of rawPoms) {
		byPath.set(raw.relativePath, raw);
		if (raw.groupId !== null && raw.artifactId !== null) {
			const coordinate = `${raw.groupId}:${raw.artifactId}`;
			const list = byCoordinate.get(coordinate) ?? [];
			list.push(raw);
			byCoordinate.set(coordinate, list);
		}
	}

	const memo = new Map<string, EffectivePom>();
	const resolving = new Set<string>();
	const warnedCycles = new Set<string>();

	const resolve = (raw: RawPom): EffectivePom => {
		const existing = memo.get(raw.relativePath);
		if (existing !== undefined) {
			return existing;
		}
		resolving.add(raw.relativePath);
		let internalParent = findInternalParent(raw, byPath, byCoordinate);
		if (internalParent !== null && resolving.has(internalParent.relativePath)) {
			if (!warnedCycles.has(raw.relativePath)) {
				warnedCycles.add(raw.relativePath);
				context.warn(
					`ignoring cyclic Maven parent reference involving ${raw.relativePath}`,
				);
			}
			internalParent = null;
		}
		const parentEffective =
			internalParent === null ? null : resolve(internalParent);

		const templates: Record<string, string> = {
			...(parentEffective?.templates ?? {}),
			...raw.properties,
		};

		const parentGroup =
			internalParent !== null
				? (parentEffective?.groupId ?? raw.parent?.groupId ?? null)
				: (raw.parent?.groupId ?? null);
		const parentArtifact =
			raw.parent?.artifactId ?? internalParent?.artifactId ?? null;
		const parentVersion =
			internalParent !== null
				? (parentEffective?.version ?? raw.parent?.version ?? null)
				: (raw.parent?.version ?? null);

		const groupTemplate = raw.groupId ?? parentGroup;
		const versionTemplate = raw.version ?? parentVersion;

		const builtins: Record<string, string> = {};
		const assignBuiltin = (key: string, value: string | null) => {
			if (value !== null) {
				builtins[key] = value;
			}
		};
		assignBuiltin("project.groupId", groupTemplate);
		assignBuiltin("pom.groupId", groupTemplate);
		assignBuiltin("project.artifactId", raw.artifactId);
		assignBuiltin("pom.artifactId", raw.artifactId);
		assignBuiltin("project.version", versionTemplate);
		assignBuiltin("pom.version", versionTemplate);
		assignBuiltin("project.parent.groupId", parentGroup);
		assignBuiltin("project.parent.artifactId", parentArtifact);
		assignBuiltin("project.parent.version", parentVersion);

		const resolvedProps = new Map<string, string>();
		for (const key of Object.keys(templates).sort(compareStrings)) {
			resolvedProps.set(
				key,
				resolveTemplate(templates[key] ?? "", templates, builtins),
			);
		}
		for (const [key, template] of Object.entries(builtins)) {
			resolvedProps.set(key, resolveTemplate(template, templates, builtins));
		}

		const groupId = nonEmpty(
			groupTemplate === null
				? null
				: resolveTemplate(groupTemplate, templates, builtins),
		);
		const version = nonEmpty(
			versionTemplate === null
				? null
				: resolveTemplate(versionTemplate, templates, builtins),
		);
		const externalParent: RawParent | null =
			internalParent === null
				? raw.parent
				: (parentEffective?.externalParent ?? null);

		const effective: EffectivePom = {
			raw,
			groupId,
			artifactId: raw.artifactId,
			version,
			templates,
			builtins,
			resolvedProps,
			dependencyManagement: [
				...(parentEffective?.dependencyManagement ?? []),
				...raw.dependencyManagement,
			],
			dependencies: [
				...(parentEffective?.dependencies ?? []),
				...raw.dependencies,
			],
			plugins: [...(parentEffective?.plugins ?? []), ...raw.plugins],
			externalParent,
		};
		resolving.delete(raw.relativePath);
		memo.set(raw.relativePath, effective);
		return effective;
	};

	for (const raw of rawPoms) {
		resolve(raw);
	}
	return memo;
}

function coordinateOf(
	groupId: string | null,
	artifactId: string | null,
): string | null {
	if (artifactId === null) {
		return null;
	}
	return groupId === null ? artifactId : `${groupId}:${artifactId}`;
}

function resolveWith(
	effective: EffectivePom,
	value: string | null,
): string | null {
	if (value === null) {
		return null;
	}
	return nonEmpty(
		resolveTemplate(value, effective.templates, effective.builtins),
	);
}

function resolveProp(effective: EffectivePom, key: string): string | null {
	return nonEmpty(effective.resolvedProps.get(key) ?? null);
}

function pluginVersion(
	effective: EffectivePom,
	artifactId: string,
): string | null {
	let version: string | null = null;
	for (const plugin of effective.plugins) {
		if (plugin.artifactId === artifactId && plugin.version !== null) {
			version = resolveWith(effective, plugin.version) ?? version;
		}
	}
	return version;
}

function pickJavaVersion(
	effective: EffectivePom,
	plugins: readonly RawPlugin[],
): string | null {
	let pluginRelease: string | null = null;
	let pluginSource: string | null = null;
	let pluginTarget: string | null = null;
	for (const plugin of plugins) {
		if (plugin.artifactId !== "maven-compiler-plugin") {
			continue;
		}
		const configuration = recordOf(plugin.configuration);
		if (configuration === null) {
			continue;
		}
		pluginRelease ??= resolveWith(
			effective,
			elementText(configuration.release),
		);
		pluginSource ??= resolveWith(effective, elementText(configuration.source));
		pluginTarget ??= resolveWith(effective, elementText(configuration.target));
	}

	const candidates: Array<string | null> = [
		pluginRelease,
		resolveProp(effective, "maven.compiler.release"),
		resolveProp(effective, "java.version"),
		pluginSource,
		resolveProp(effective, "maven.compiler.source"),
		pluginTarget,
		resolveProp(effective, "maven.compiler.target"),
	];
	for (const candidate of candidates) {
		if (candidate !== null && !candidate.includes("${")) {
			return candidate;
		}
	}
	return null;
}

function resolveDependencyVersion(
	raw: RawDependency,
	effective: EffectivePom,
): {
	groupId: string | null;
	artifactId: string | null;
	version: string | null;
	scope: string | null;
	type: string | null;
} {
	return {
		groupId: resolveWith(effective, raw.groupId) ?? effective.groupId,
		artifactId: resolveWith(effective, raw.artifactId),
		version: resolveWith(effective, raw.version),
		scope: resolveWith(effective, raw.scope),
		type: resolveWith(effective, raw.type),
	};
}

function bootVersionFor(effective: EffectivePom): string | null {
	const parent = effective.externalParent;
	if (parent !== null) {
		const artifact = parent.artifactId;
		if (artifact?.startsWith("spring-boot-")) {
			const version = resolveWith(effective, parent.version);
			if (version !== null) {
				return version;
			}
		}
	}

	for (const raw of effective.dependencyManagement) {
		const resolved = resolveDependencyVersion(raw, effective);
		const scope = (resolved.scope ?? "").toLowerCase();
		const type = (resolved.type ?? "").toLowerCase();
		if (
			scope === "import" &&
			type === "pom" &&
			resolved.groupId === "org.springframework.boot" &&
			resolved.artifactId === "spring-boot-dependencies" &&
			resolved.version !== null
		) {
			return resolved.version;
		}
	}

	const property = resolveProp(effective, "spring-boot.version");
	if (property !== null) {
		return property;
	}
	return pluginVersion(effective, "spring-boot-maven-plugin");
}

function buildEffective(
	effective: EffectivePom,
	dirByCoordinate: ReadonlyMap<string, string>,
	knownDirs: ReadonlySet<string>,
	edges: GraphEdge[],
	context: DetectorContext,
): JavaBuildFacts {
	const managedVersions = new Map<string, string>();
	const managedScopes = new Map<string, string>();
	let hasBomImport = false;
	let bootFromBom: string | null = null;

	for (const raw of effective.dependencyManagement) {
		const resolved = resolveDependencyVersion(raw, effective);
		const coordinate = coordinateOf(resolved.groupId, resolved.artifactId);
		if (coordinate === null) {
			continue;
		}
		const scope = (resolved.scope ?? "").toLowerCase();
		const type = (resolved.type ?? "").toLowerCase();
		if (scope === "import" && type === "pom") {
			hasBomImport = true;
			if (
				resolved.groupId === "org.springframework.boot" &&
				resolved.artifactId === "spring-boot-dependencies" &&
				resolved.version !== null
			) {
				bootFromBom = resolved.version;
			}
			continue;
		}
		if (resolved.version !== null) {
			managedVersions.set(coordinate, resolved.version);
		}
		if (scope.length > 0) {
			managedScopes.set(coordinate, scope);
		}
	}

	const externalArtifact = effective.externalParent?.artifactId ?? null;
	const externalBootParent = externalArtifact?.startsWith("spring-boot-");
	const hasManagement =
		hasBomImport ||
		managedVersions.size > 0 ||
		externalBootParent ||
		effective.externalParent !== null;

	const selfCoordinate = coordinateOf(effective.groupId, effective.artifactId);
	const selfDir = effective.raw.dir;

	const runtime: Dependency[] = [];
	const dev: Dependency[] = [];
	const internal: Dependency[] = [];
	const internalNames = new Set<string>();
	const seen = new Map<
		string,
		{ dependency: Dependency; bucket: "runtime" | "dev" }
	>();

	for (const raw of effective.dependencies) {
		const resolved = resolveDependencyVersion(raw, effective);
		const coordinate = coordinateOf(resolved.groupId, resolved.artifactId);
		if (coordinate === null) {
			continue;
		}
		const scope = (
			resolved.scope ??
			managedScopes.get(coordinate) ??
			"compile"
		).toLowerCase();
		if (scope === "import") {
			continue;
		}
		const explicitVersion = resolved.version;
		let specifier: string | null;
		let managed: boolean;
		if (explicitVersion !== null) {
			specifier = explicitVersion;
			managed = false;
		} else {
			const managedVersion = managedVersions.get(coordinate);
			if (managedVersion !== undefined) {
				specifier = managedVersion;
				managed = true;
			} else {
				specifier = null;
				managed = hasManagement;
			}
		}

		const targetDir = dirByCoordinate.get(coordinate);
		if (
			targetDir !== undefined &&
			targetDir !== selfDir &&
			coordinate !== selfCoordinate
		) {
			if (!internalNames.has(coordinate)) {
				internalNames.add(coordinate);
				internal.push({
					name: coordinate,
					specifier: specifier === null ? null : context.redact(specifier),
					basis: "declared",
				});
				edges.push({ from: selfDir, to: targetDir, type: "workspace" });
			}
			continue;
		}

		seen.set(coordinate, {
			bucket: scope === "test" ? "dev" : "runtime",
			dependency: {
				name: coordinate,
				specifier: specifier === null ? null : context.redact(specifier),
				resolved: null,
				scope: context.redact(scope),
				managed,
				basis: "declared",
			},
		});
	}

	for (const entry of seen.values()) {
		if (entry.bucket === "dev") {
			dev.push(entry.dependency);
		} else {
			runtime.push(entry.dependency);
		}
	}

	const hasSpringBootPlugin = effective.plugins.some(
		(plugin) => plugin.artifactId === "spring-boot-maven-plugin",
	);
	let springBootVersion = bootVersionFor(effective) ?? bootFromBom;
	if (springBootVersion === null) {
		for (const raw of effective.dependencies) {
			const resolved = resolveDependencyVersion(raw, effective);
			if (
				resolved.groupId === "org.springframework.boot" &&
				resolved.artifactId !== null &&
				resolved.artifactId.startsWith("spring-boot-") &&
				resolved.version !== null
			) {
				springBootVersion = resolved.version;
				break;
			}
		}
	}

	const kotlinVersion =
		resolveProp(effective, "kotlin.version") ??
		pluginVersion(effective, "kotlin-maven-plugin");

	for (const moduleName of effective.raw.modules) {
		const normalizedModule = moduleName.replace(/\/+$/, "");
		const targetDir = resolveInsideDir(selfDir, normalizedModule);
		if (targetDir === null) {
			context.warn(
				`ignoring Maven module "${moduleName}" outside the repository root in ${effective.raw.relativePath}`,
			);
			continue;
		}
		if (!knownDirs.has(targetDir)) {
			context.warn(
				`unresolved Maven module "${moduleName}" in ${effective.raw.relativePath}`,
			);
			continue;
		}
		edges.push({ from: selfDir, to: targetDir, type: "workspace" });
	}

	return createBuildFacts(selfDir, {
		name: effective.artifactId,
		groupId: effective.groupId,
		maven: true,
		packaging: effective.raw.packaging ?? "jar",
		aggregator: effective.raw.modules.length > 0,
		dependencies: {
			runtime: runtime.sort((left, right) =>
				compareStrings(left.name, right.name),
			),
			dev: dev.sort((left, right) => compareStrings(left.name, right.name)),
			internal: internal.sort((left, right) =>
				compareStrings(left.name, right.name),
			),
		},
		springBootVersion,
		kotlinVersion,
		javaVersion: pickJavaVersion(effective, effective.plugins),
		hasSpringBootPlugin,
	});
}

export async function parseMaven(
	context: DetectorContext,
): Promise<BuildParseResult> {
	const pomPaths = context.files.paths.filter(
		(relativePath) =>
			path.posix.basename(relativePath) === "pom.xml" &&
			!/(^|\/)(?:\.env(?:\.|$)|credentials|secrets)/i.test(relativePath),
	);
	const rawPoms: RawPom[] = [];
	for (const relativePath of pomPaths) {
		const text = await readOptionalText(context, relativePath, {
			warnOnBinary: true,
		});
		if (text === null) {
			continue;
		}
		const parsed = parsePom(text, relativePath, context);
		if (parsed !== null) {
			rawPoms.push(parsed);
		}
	}

	const factsByDir = new Map<string, JavaBuildFacts>();
	const edges: GraphEdge[] = [];
	if (rawPoms.length === 0) {
		return { factsByDir, edges };
	}

	const effectiveByPath = resolveEffectivePoms(rawPoms, context);
	const dirByCoordinate = new Map<string, string>();
	const knownDirs = new Set<string>();
	for (const raw of rawPoms) {
		knownDirs.add(raw.dir);
	}
	for (const effective of effectiveByPath.values()) {
		const coordinate = coordinateOf(effective.groupId, effective.artifactId);
		if (coordinate === null) {
			continue;
		}
		if (!dirByCoordinate.has(coordinate)) {
			dirByCoordinate.set(coordinate, effective.raw.dir);
		}
	}

	for (const effective of effectiveByPath.values()) {
		const facts = buildEffective(
			effective,
			dirByCoordinate,
			knownDirs,
			edges,
			context,
		);
		const existing = factsByDir.get(facts.dir);
		if (existing === undefined) {
			factsByDir.set(facts.dir, facts);
		} else {
			existing.dependencies.runtime.push(...facts.dependencies.runtime);
			existing.dependencies.dev.push(...facts.dependencies.dev);
			existing.dependencies.internal.push(...facts.dependencies.internal);
			existing.name ??= facts.name;
			existing.groupId ??= facts.groupId;
			existing.packaging ??= facts.packaging;
			existing.aggregator ||= facts.aggregator;
			existing.springBootVersion ??= facts.springBootVersion;
			existing.kotlinVersion ??= facts.kotlinVersion;
			existing.javaVersion ??= facts.javaVersion;
			existing.hasSpringBootPlugin ||= facts.hasSpringBootPlugin;
		}
	}

	return { factsByDir, edges };
}
