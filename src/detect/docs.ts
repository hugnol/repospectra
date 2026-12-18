import path from "node:path";
import type { Component } from "../manifest/schema.ts";
import { isDeniedPath } from "../util/deny.ts";
import { FileTooLargeError } from "./files.ts";
import { compareStrings, createOwnership, joinPath } from "./ownership.ts";
import type { DetectorContext } from "./registry.ts";

/**
 * Universal docs detector.
 *
 * - `docs.readme`: nearest README in the component directory (first match of a
 *   fixed candidate order), repo-relative POSIX path or null.
 * - `docs.files`: documentation files owned by the component (deepest
 *   component directory wins), capped at `MAX_DOCS_PER_COMPONENT`, sorted.
 * - `system.description`: the first meaningful paragraph of the root README,
 *   whitespace-collapsed, redacted, and capped at `DESCRIPTION_LIMIT` chars.
 *
 * README content is untrusted text: only the capped, redacted description is
 * emitted; the document body is never copied into the manifest.
 */

const README_CANDIDATES = [
	"README.md",
	"readme.md",
	"README",
	"README.mdx",
] as const;

const DOC_EXTENSIONS = new Set([
	".md",
	".mdx",
	".markdown",
	".rst",
	".adoc",
	".txt",
]);

const DOC_BASENAME_PREFIXES = [
	"readme",
	"contributing",
	"changelog",
	"architecture",
	"license",
];

const MAX_DOCS_PER_COMPONENT = 100;
export const DESCRIPTION_LIMIT = 280;

/**
 * Redact free text and cap it to DESCRIPTION_LIMIT characters, preferring the
 * last word boundary and appending an ellipsis when truncated. Shared by
 * README-derived and config-supplied system descriptions.
 */
export function formatDescription(
	text: string,
	redact: (value: string) => string,
): string {
	const redacted = redact(text);
	if (redacted.length <= DESCRIPTION_LIMIT) {
		return redacted;
	}
	const cut = redacted.slice(0, DESCRIPTION_LIMIT - 1);
	const lastSpace = cut.lastIndexOf(" ");
	const kept =
		lastSpace > DESCRIPTION_LIMIT * 0.6 ? cut.slice(0, lastSpace) : cut;
	return `${kept.trimEnd()}…`;
}

export interface DocsDetectionResult {
	components: Component[];
	description: string | null;
}

async function safeRead(
	context: DetectorContext,
	relativePath: string,
): Promise<string | null> {
	try {
		return await context.read(relativePath);
	} catch (error) {
		if (error instanceof FileTooLargeError) {
			context.warn(`skipping docs file ${relativePath}: ${error.message}`);
			return null;
		}
		throw error;
	}
}

function readmePathFor(
	context: DetectorContext,
	componentDir: string,
): string | null {
	for (const candidate of README_CANDIDATES) {
		const relativePath = joinPath(componentDir, candidate);
		if (context.files.has(relativePath) && !isDeniedPath(relativePath)) {
			return relativePath;
		}
	}
	return null;
}

function isDocsCandidate(relativePath: string): boolean {
	if (isDeniedPath(relativePath)) {
		return false;
	}
	const extension = path.posix.extname(relativePath).toLowerCase();
	if (!DOC_EXTENSIONS.has(extension)) {
		return false;
	}
	const basename = path.posix.basename(relativePath).toLowerCase();
	if (
		DOC_BASENAME_PREFIXES.some(
			(prefix) => basename === prefix || basename.startsWith(`${prefix}.`),
		)
	) {
		return true;
	}
	const directories = relativePath
		.split("/")
		.slice(0, -1)
		.map((segment) => segment.toLowerCase());
	return directories.includes("docs") || directories.includes("doc");
}

function stripFrontMatter(text: string): string {
	return text
		.replace(/^\uFEFF/, "")
		.replace(/^---\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)/, "");
}

function isSkippedOpeningLine(line: string): boolean {
	return (
		/^#{1,6}\s/.test(line) ||
		line.startsWith("![") ||
		line.startsWith("[![") ||
		line.startsWith("<") ||
		line.startsWith("|") ||
		/^-{3,}$/.test(line) ||
		/^[-*+]\s/.test(line) ||
		/^\d+[.)]\s/.test(line) ||
		line.startsWith(">")
	);
}

function firstParagraph(text: string): string | null {
	const lines = stripFrontMatter(text).split(/\r?\n/);
	const paragraph: string[] = [];
	let fence: string | null = null;

	for (const rawLine of lines) {
		const line = rawLine.trim();
		if (fence !== null) {
			if (line.startsWith(fence)) {
				fence = null;
			}
			continue;
		}
		if (line.startsWith("```") || line.startsWith("~~~")) {
			fence = line.slice(0, 3);
			continue;
		}
		if (line.length === 0) {
			if (paragraph.length > 0) {
				break;
			}
			continue;
		}
		if (paragraph.length === 0 && isSkippedOpeningLine(line)) {
			continue;
		}
		if (paragraph.length > 0 && /^#{1,6}\s/.test(line)) {
			break;
		}
		paragraph.push(line);
	}

	if (paragraph.length === 0) {
		return null;
	}
	const textOut = paragraph
		.join(" ")
		.replace(/!\[[^\]]*\]\([^)]*\)/g, "")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/<[^>]+>/g, "")
		.replace(/`+/g, "")
		.replace(/\*\*([^*]+)\*\*/g, "$1")
		.replace(/__([^_]+)__/g, "$1")
		.replace(/\*([^*\n]+)\*/g, "$1")
		.replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,;:!?]|$)/g, "$1$2")
		.replace(/\s+/g, " ")
		.trim();
	if (textOut.length === 0) {
		return null;
	}
	return textOut;
}

async function extractDescription(
	context: DetectorContext,
	readmePath: string | null,
): Promise<string | null> {
	if (readmePath === null) {
		return null;
	}
	const text = await safeRead(context, readmePath);
	if (text === null) {
		return null;
	}
	const paragraph = firstParagraph(text);
	if (paragraph === null) {
		return null;
	}
	return formatDescription(paragraph, context.redact);
}

export async function detectDocs(
	context: DetectorContext,
	components: readonly Component[],
): Promise<DocsDetectionResult> {
	const ownership = createOwnership(
		components.map((component) => component.path),
	);
	const filesByComponent = new Map<string, string[]>();
	for (const component of components) {
		filesByComponent.set(component.id, []);
	}
	for (const relativePath of context.files.paths) {
		if (!isDocsCandidate(relativePath)) {
			continue;
		}
		const ownerId = ownership(relativePath);
		if (ownerId === null) {
			continue;
		}
		filesByComponent.get(ownerId)?.push(relativePath);
	}

	const enriched: Component[] = [];
	let rootReadme: string | null = null;

	for (const component of components) {
		const readme = readmePathFor(context, component.path);
		if (component.id === ".") {
			rootReadme = readme;
		}
		const docsFiles = filesByComponent.get(component.id) ?? [];
		const uniqueSorted = [...new Set(docsFiles)].sort(compareStrings);
		enriched.push({
			...component,
			docs: {
				readme,
				files: uniqueSorted.slice(0, MAX_DOCS_PER_COMPONENT),
			},
		});
	}

	const description = await extractDescription(context, rootReadme);
	return { components: enriched, description };
}
