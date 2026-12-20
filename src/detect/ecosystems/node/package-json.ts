import path from "node:path";
import type { ComponentKind } from "../../../manifest/schema.ts";
import { isAbsolutePath } from "../../../util/paths.ts";
import type { FileIndex } from "../../files.ts";
import type { DetectorContext } from "../../registry.ts";

export interface PackageJson {
	[key: string]: unknown;
	name?: unknown;
	version?: unknown;
	private?: unknown;
	type?: unknown;
	main?: unknown;
	module?: unknown;
	types?: unknown;
	bin?: unknown;
	exports?: unknown;
	scripts?: unknown;
	dependencies?: unknown;
	devDependencies?: unknown;
	optionalDependencies?: unknown;
	peerDependencies?: unknown;
	packageManager?: unknown;
	workspaces?: unknown;
}

const SERVER_FRAMEWORKS = [
	"hono",
	"express",
	"fastify",
	"koa",
	"@nestjs/core",
	"next",
];

const UI_FRAMEWORKS = ["react", "vue", "svelte", "solid-js", "vite"];

const TYPESCRIPT_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts"]);
const JAVASCRIPT_EXTENSIONS = new Set([".js", ".jsx", ".mjs", ".cjs"]);

export function compareStrings(left: string, right: string): number {
	if (left < right) {
		return -1;
	}
	if (left > right) {
		return 1;
	}
	return 0;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asString(value: unknown): string | null {
	if (typeof value !== "string") {
		return null;
	}
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

export function asStringRecord(value: unknown): Record<string, string> {
	if (!isRecord(value)) {
		return {};
	}
	const result: Record<string, string> = {};
	for (const [key, entry] of Object.entries(value)) {
		if (typeof entry === "string") {
			result[key] = entry;
		}
	}
	return result;
}

export async function readPackageJson(
	context: DetectorContext,
	relativePath: string,
): Promise<PackageJson | null> {
	if (!context.files.has(relativePath)) {
		return null;
	}
	let raw: unknown;
	try {
		raw = await context.readJson<unknown>(relativePath);
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		throw new Error(`Malformed ${relativePath}: ${detail}`);
	}
	if (raw === null) {
		throw new Error(`Malformed ${relativePath}: file is not UTF-8 text`);
	}
	if (!isRecord(raw)) {
		throw new Error(`Malformed ${relativePath}: expected a JSON object`);
	}
	return raw as PackageJson;
}

function isPresent(value: unknown): boolean {
	return value !== undefined && value !== null;
}

function hasBinField(value: unknown): boolean {
	if (typeof value === "string") {
		return value.trim().length > 0;
	}
	if (isRecord(value)) {
		return Object.values(value).some(
			(entry) => typeof entry === "string" && entry.trim().length > 0,
		);
	}
	return false;
}

function runtimeDependencyNames(pkg: PackageJson): Set<string> {
	const names = new Set<string>();
	for (const field of [
		pkg.dependencies,
		pkg.optionalDependencies,
		pkg.peerDependencies,
	]) {
		for (const name of Object.keys(asStringRecord(field))) {
			names.add(name);
		}
	}
	return names;
}

/** All declared dependency names (runtime + dev), for detector gating. */
export function packageDependencyNames(pkg: PackageJson | null): Set<string> {
	if (pkg === null) {
		return new Set<string>();
	}
	const names = runtimeDependencyNames(pkg);
	for (const name of Object.keys(asStringRecord(pkg.devDependencies))) {
		names.add(name);
	}
	return names;
}

/**
 * Declared specifiers by dependency name. Runtime scopes win over dev, matching
 * dependency emission order.
 */
export function packageDependencySpecifiers(
	pkg: PackageJson | null,
): Map<string, string> {
	const specifiers = new Map<string, string>();
	if (pkg === null) {
		return specifiers;
	}
	for (const field of [
		pkg.dependencies,
		pkg.optionalDependencies,
		pkg.peerDependencies,
		pkg.devDependencies,
	]) {
		for (const [name, specifier] of Object.entries(asStringRecord(field))) {
			if (!specifiers.has(name)) {
				specifiers.set(name, specifier);
			}
		}
	}
	return specifiers;
}

/**
 * Deterministic component kind rules:
 * - workspace root when the repository has workspace packages;
 * - tool when `bin` is present and there are no server/application signals;
 * - application when `scripts.start` exists, a server framework is declared,
 *   or `scripts.dev` coexists with a UI/build framework;
 * - library when `main`/`module`/`exports`/`types` or an entrypoint file is
 *   present;
 * - unknown otherwise.
 */
export function classifyComponentKind(
	pkg: PackageJson | null,
	isWorkspaceRoot: boolean,
	entrypoints: readonly string[] = [],
): ComponentKind {
	if (isWorkspaceRoot) {
		return "workspace-root";
	}
	if (pkg === null) {
		return "unknown";
	}
	const scripts = asStringRecord(pkg.scripts);
	const dependencyNames = runtimeDependencyNames(pkg);
	const hasServerFramework = SERVER_FRAMEWORKS.some((name) =>
		dependencyNames.has(name),
	);
	const hasUiFramework = UI_FRAMEWORKS.some((name) =>
		dependencyNames.has(name),
	);
	const serverSignals =
		"start" in scripts ||
		hasServerFramework ||
		("dev" in scripts && hasUiFramework);

	if (hasBinField(pkg.bin) && !serverSignals) {
		return "tool";
	}
	if (serverSignals) {
		return "application";
	}
	if (
		isPresent(pkg.main) ||
		isPresent(pkg.module) ||
		isPresent(pkg.exports) ||
		isPresent(pkg.types) ||
		entrypoints.length > 0
	) {
		return "library";
	}
	return "unknown";
}

function looksLikeFilePath(value: string): boolean {
	const trimmed = value.trim();
	if (trimmed.length === 0 || isAbsolutePath(trimmed)) {
		return false;
	}
	if (trimmed.startsWith("./")) {
		return true;
	}
	return /^[\w@./-]+\.(?:[cm]?[jt]sx?|json|node|wasm|css)$/i.test(trimmed);
}

function addEntrypoint(value: unknown, entries: Set<string>): void {
	const entry = asString(value);
	if (entry === null || !looksLikeFilePath(entry)) {
		return;
	}
	entries.add(entry.replace(/^\.\//, ""));
}

function collectExportPaths(value: unknown, entries: Set<string>): void {
	if (typeof value === "string") {
		addEntrypoint(value, entries);
		return;
	}
	if (Array.isArray(value)) {
		for (const item of value) {
			collectExportPaths(item, entries);
		}
		return;
	}
	if (isRecord(value)) {
		for (const item of Object.values(value)) {
			collectExportPaths(item, entries);
		}
	}
}

export function collectEntrypoints(
	pkg: PackageJson | null,
	componentDir: string,
	files: FileIndex,
): string[] {
	const entries = new Set<string>();
	if (pkg !== null) {
		addEntrypoint(pkg.main, entries);
		addEntrypoint(pkg.module, entries);
		addEntrypoint(pkg.types, entries);
		if (typeof pkg.bin === "string") {
			addEntrypoint(pkg.bin, entries);
		} else if (isRecord(pkg.bin)) {
			for (const value of Object.values(pkg.bin)) {
				addEntrypoint(value, entries);
			}
		}
		collectExportPaths(pkg.exports, entries);
	}

	for (const candidate of [
		"index.ts",
		"index.tsx",
		"index.js",
		"index.mjs",
		"index.cjs",
		"src/index.ts",
		"src/index.js",
		"src/main.ts",
		"src/main.js",
	]) {
		const relativePath =
			componentDir === "." ? candidate : `${componentDir}/${candidate}`;
		if (files.has(relativePath)) {
			entries.add(candidate);
		}
	}

	return [...entries].sort(compareStrings);
}

export function isUnder(relativePath: string, directory: string): boolean {
	if (directory === ".") {
		return true;
	}
	return relativePath === directory || relativePath.startsWith(`${directory}/`);
}

export function detectLanguage(
	files: FileIndex,
	componentDir: string,
): "typescript" | "javascript" | null {
	let hasJavaScript = false;
	for (const relativePath of files.paths) {
		if (!isUnder(relativePath, componentDir)) {
			continue;
		}
		const extension = path.posix.extname(relativePath).toLowerCase();
		if (TYPESCRIPT_EXTENSIONS.has(extension)) {
			return "typescript";
		}
		if (JAVASCRIPT_EXTENSIONS.has(extension)) {
			hasJavaScript = true;
		}
	}
	return hasJavaScript ? "javascript" : null;
}

export function sortedScripts(
	pkg: PackageJson | null,
	redact: (value: string) => string = (value) => value,
): Record<string, string> {
	const scripts = pkg === null ? {} : asStringRecord(pkg.scripts);
	const sorted: Record<string, string> = {};
	for (const key of Object.keys(scripts).sort(compareStrings)) {
		sorted[key] = redact(scripts[key] ?? "");
	}
	return sorted;
}
