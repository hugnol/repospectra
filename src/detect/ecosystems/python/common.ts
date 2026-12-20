import path from "node:path";
import type { GraphEdge, Table } from "../../../manifest/schema.ts";
import { isAbsolutePath } from "../../../util/paths.ts";
import { FileTooLargeError } from "../../files.ts";
import { compareStrings } from "../../ownership.ts";
import type { DetectorContext } from "../../registry.ts";

/** Shared helpers for the Python detector. No code is executed. */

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

export function asStringArray(value: unknown): string[] {
	if (!Array.isArray(value)) {
		return [];
	}
	return value
		.map((item) => asString(item))
		.filter((item): item is string => item !== null);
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

export function fileBelongsToDir(relativePath: string, dir: string): boolean {
	if (dir === ".") {
		return true;
	}
	return relativePath === dir || relativePath.startsWith(`${dir}/`);
}

const NOISE_DIRS = new Set([
	".venv",
	"venv",
	"env",
	".env",
	"__pycache__",
	".git",
	"node_modules",
	".tox",
	".mypy_cache",
	".pytest_cache",
	".ruff_cache",
	"site-packages",
	"build",
	"dist",
	"target",
	"vendor",
]);

export function isNoiseDirectory(relativePath: string): boolean {
	return relativePath
		.split("/")
		.slice(0, -1)
		.some((segment) => NOISE_DIRS.has(segment.toLowerCase()));
}

export function isTestSource(relativePath: string): boolean {
	const directory = relativePath.split("/").slice(0, -1);
	if (
		directory.some(
			(segment) =>
				/^(?:tests?|testing)$/i.test(segment) ||
				/(?:^|[-_])tests?$/i.test(segment) ||
				/\dtests?$/i.test(segment),
		)
	) {
		return true;
	}
	return /(^|\/)(?:test_[\w]+|[\w]+_test|conftest)\.py$/i.test(relativePath);
}

const DOCUMENTATION_OR_EXAMPLE_DIRECTORIES = new Set([
	"docs",
	"doc",
	"docs_src",
	"examples",
	"example",
	"samples",
	"sample",
	"demos",
	"demo",
	"benchmarks",
	"benchmark",
]);

export function isDocumentationOrExampleSource(relativePath: string): boolean {
	return relativePath
		.split("/")
		.slice(0, -1)
		.some((segment) =>
			DOCUMENTATION_OR_EXAMPLE_DIRECTORIES.has(segment.toLowerCase()),
		);
}

export function isPythonSource(relativePath: string): boolean {
	return relativePath.toLowerCase().endsWith(".py");
}

export function isDeniedBuildPath(relativePath: string): boolean {
	return /(^|\/)(?:\.env(?:\.|$)|credentials|secrets)/i.test(relativePath);
}

export function isRequirementsFile(relativePath: string): boolean {
	if (
		isNoiseDirectory(relativePath) ||
		isDeniedBuildPath(relativePath) ||
		isTestSource(relativePath) ||
		isDocumentationOrExampleSource(relativePath)
	) {
		return false;
	}
	const basename = path.posix.basename(relativePath).toLowerCase();
	return /^requirements(?:[-_.][a-z0-9._-]+)?\.txt$/.test(basename);
}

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

export function addEdge(edges: GraphEdge[], from: string, to: string): void {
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

export function stripSqlComments(text: string): string {
	let result = "";
	let index = 0;
	while (index < text.length) {
		const character = text[index];
		const next = text[index + 1];
		if (character === "-" && next === "-") {
			while (index < text.length && text[index] !== "\n") {
				index += 1;
			}
			continue;
		}
		if (character === "/" && next === "*") {
			index += 2;
			while (
				index < text.length &&
				!(text[index] === "*" && text[index + 1] === "/")
			) {
				if (text[index] === "\n" || text[index] === "\r") {
					result += text[index];
				}
				index += 1;
			}
			index += 2;
			continue;
		}
		if (character === "'") {
			result += character;
			index += 1;
			while (index < text.length) {
				const current = text[index] ?? "";
				result += current;
				index += 1;
				if (current === "'" && text[index] === "'") {
					result += "'";
					index += 1;
					continue;
				}
				if (current === "'") {
					break;
				}
			}
			continue;
		}
		result += character;
		index += 1;
	}
	return result;
}

export function extractSqlTables(relativePath: string, text: string): Table[] {
	const stripped = stripSqlComments(text);
	const names = new Set<string>();
	const pattern =
		/\bCREATE\s+(?:TEMPORARY\s+|TEMP\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:[`"[]?[A-Za-z_][\w$]*[`"\]]?\s*\.\s*)?[`"[]?[A-Za-z_][\w$]*[`"\]]?)/gi;
	for (const match of stripped.matchAll(pattern)) {
		const raw = match[1];
		if (raw === undefined) {
			continue;
		}
		const identifier = raw
			.trim()
			.replace(/^[`"[]|[`"\]]$/g, "")
			.trim()
			.replace(/^[`"[]|[`"\]]$/g, "")
			.trim();
		if (/^[A-Za-z_][\w$]*$/.test(identifier)) {
			names.add(identifier);
		}
	}
	return [...names].sort(compareStrings).map((name) => ({
		name,
		source: relativePath,
		basis: "heuristic" as const,
	}));
}

export { compareStrings };
