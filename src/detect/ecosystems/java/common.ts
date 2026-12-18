import path from "node:path";
import type { Component, GraphEdge } from "../../../manifest/schema.ts";
import { isAbsolutePath } from "../../../util/paths.ts";
import { FileTooLargeError } from "../../files.ts";
import { compareStrings } from "../../ownership.ts";
import type { DetectorContext } from "../../registry.ts";

/**
 * Shared Java/Kotlin build facts. Maven and Gradle parsers each fill their own
 * subset and `index.ts` merges facts for directories that contain both build
 * systems. Never execute a build tool: everything here comes from file text.
 */
export interface JavaBuildFacts {
	dir: string;
	name: string | null;
	groupId: string | null;
	maven: boolean;
	gradle: boolean;
	packaging: string | null;
	/** True when the project declares child modules/subprojects. */
	aggregator: boolean;
	dependencies: Component["dependencies"];
	springBootVersion: string | null;
	kotlinVersion: string | null;
	javaVersion: string | null;
	hasSpringBootPlugin: boolean;
}

export interface BuildParseResult {
	factsByDir: Map<string, JavaBuildFacts>;
	edges: GraphEdge[];
}

export function createBuildFacts(
	dir: string,
	overrides: Partial<JavaBuildFacts> = {},
): JavaBuildFacts {
	return {
		dir,
		name: null,
		groupId: null,
		maven: false,
		gradle: false,
		packaging: null,
		aggregator: false,
		dependencies: { runtime: [], dev: [], internal: [] },
		springBootVersion: null,
		kotlinVersion: null,
		javaVersion: null,
		hasSpringBootPlugin: false,
		...overrides,
	};
}

export function getOrCreateFacts(
	map: Map<string, JavaBuildFacts>,
	dir: string,
): JavaBuildFacts {
	const existing = map.get(dir);
	if (existing !== undefined) {
		return existing;
	}
	const created = createBuildFacts(dir);
	map.set(dir, created);
	return created;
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

export function asArray(value: unknown): unknown[] {
	if (value === undefined || value === null) {
		return [];
	}
	return Array.isArray(value) ? value : [value];
}

export function dirOf(relativePath: string): string {
	const dirname = path.posix.dirname(relativePath);
	return dirname === "." || dirname === "" ? "." : dirname;
}

export function normalizeDir(value: string): string | null {
	const posix = value.replace(/\\/g, "/").trim();
	if (posix.length === 0) {
		return null;
	}
	const normalized = path.posix.normalize(posix).replace(/\/+$/, "");
	if (
		normalized.length === 0 ||
		normalized === "." ||
		isAbsolutePath(normalized) ||
		normalized === ".." ||
		normalized.startsWith("../")
	) {
		return normalized === "." || normalized.length === 0 ? "." : null;
	}
	return normalized.replace(/^\.\//, "");
}

/** Resolve `relative` against a component directory, rejecting root escapes. */
export function resolveInsideDir(
	fromDir: string,
	relative: string,
): string | null {
	const posixRelative = relative.replace(/\\/g, "/").trim();
	if (posixRelative.length === 0 || isAbsolutePath(posixRelative)) {
		return null;
	}
	const joined =
		fromDir === "." ? posixRelative : path.posix.join(fromDir, posixRelative);
	const normalized = path.posix.normalize(joined).replace(/\/+$/, "");
	if (
		normalized.length === 0 ||
		normalized === ".." ||
		normalized.startsWith("../") ||
		isAbsolutePath(normalized)
	) {
		return null;
	}
	return normalized === "." ? "." : normalized;
}

export function extensionOf(relativePath: string): string {
	const dot = relativePath.lastIndexOf(".");
	return dot === -1 ? "" : relativePath.slice(dot).toLowerCase();
}

export function isJavaSource(relativePath: string): boolean {
	return extensionOf(relativePath) === ".java";
}

export function isKotlinSource(relativePath: string): boolean {
	return extensionOf(relativePath) === ".kt";
}

export function isJvmSource(relativePath: string): boolean {
	const extension = extensionOf(relativePath);
	return extension === ".java" || extension === ".kt";
}

/** Main/test convention: skip `src/test`, `src/integrationTest`, `src/it`. */
export function isTestSource(relativePath: string): boolean {
	return /(^|\/)src\/(?:test|integrationTest|it)\//.test(relativePath);
}

export function isDeniedBuildPath(relativePath: string): boolean {
	return /(^|\/)(?:\.env(?:\.|$)|credentials|secrets)/i.test(relativePath);
}

/**
 * Read an optional text file. Oversized/unreadable optional inputs warn and
 * skip rather than aborting the scan. Denied files remain fatal (FileIndex
 * throws DeniedFileError, which callers must not swallow).
 */
export async function readOptionalText(
	context: DetectorContext,
	relativePath: string,
	options: { warnOnBinary?: boolean } = {},
): Promise<string | null> {
	try {
		const text = await context.read(relativePath);
		if (text === null && options.warnOnBinary === true) {
			context.warn(`skipping ${relativePath}: not UTF-8 text`);
		}
		return text;
	} catch (error) {
		if (error instanceof FileTooLargeError) {
			context.warn(`skipping ${relativePath}: exceeds the file size limit`);
			return null;
		}
		throw error;
	}
}

export function uniqueSorted(values: readonly string[]): string[] {
	return [...new Set(values)].sort(compareStrings);
}

export function dedupeDependencies(
	items: Component["dependencies"]["runtime"],
): Component["dependencies"]["runtime"] {
	return items.sort((left, right) => compareStrings(left.name, right.name));
}

export function addEdge(edges: GraphEdge[], from: string, to: string): void {
	edges.push({ from, to, type: "workspace" });
}

export { compareStrings };
