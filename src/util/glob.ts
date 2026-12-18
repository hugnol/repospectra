/**
 * Glob matching for ignore/include patterns and workspace package patterns.
 *
 * Supported syntax:
 * - `*` matches within a single path segment (no `/`)
 * - `**` matches across segments (including `/`)
 * - `?` matches one character within a segment
 * - a trailing `/` is treated as `<pattern>/**` (directory contents)
 *
 * A pattern containing `/` is matched against the whole relative POSIX path.
 * A pattern without `/` is matched against every path segment, so `dist`
 * ignores any `dist` directory at any depth and `*.log` ignores any `.log`
 * file.
 */

import { isAbsolutePath } from "./paths.ts";

const GLOB_SPECIAL = /[.+^${}()|[\]\\]/g;

function escapeRegExp(value: string): string {
	return value.replace(GLOB_SPECIAL, "\\$&");
}

export function compileGlob(pattern: string): RegExp {
	let source = pattern.replace(/\\/g, "/");
	if (source.startsWith("./")) {
		source = source.slice(2);
	}
	if (source.endsWith("/")) {
		source = `${source}**`;
	}

	let body = "";
	for (let index = 0; index < source.length; index += 1) {
		const character = source[index];
		if (character === "*") {
			if (source[index + 1] === "*") {
				if (source[index + 2] === "/") {
					body += "(?:.*/)?";
					index += 2;
				} else {
					body += ".*";
					index += 1;
				}
			} else {
				body += "[^/]*";
			}
			continue;
		}
		if (character === "?") {
			body += "[^/]";
			continue;
		}
		body += escapeRegExp(character ?? "");
	}

	return new RegExp(`^${body}$`);
}

export function matchesGlob(path: string, pattern: string): boolean {
	const normalizedPath = path.replace(/\\/g, "/");
	const normalizedPattern = pattern.replace(/\\/g, "/");
	const compiled = compileGlob(normalizedPattern);
	if (normalizedPattern.includes("/")) {
		return compiled.test(normalizedPath);
	}
	return normalizedPath.split("/").some((segment) => compiled.test(segment));
}

/**
 * Return a human-readable reason when a repository-relative glob pattern is
 * unsafe, or `null` when it is valid. Ignore negation (`!`) is stripped before
 * validation; absolute paths and `..` path segments are always rejected.
 */
export function globPatternError(pattern: string): string | null {
	let normalized = pattern.replace(/\\/g, "/");
	if (normalized.startsWith("!")) {
		normalized = normalized.slice(1);
	}
	if (normalized.startsWith("./")) {
		normalized = normalized.slice(2);
	}
	if (isAbsolutePath(normalized)) {
		return "must be repository-relative (absolute paths are not allowed)";
	}
	if (normalized.split("/").includes("..")) {
		return 'must not contain ".." path segments';
	}
	return null;
}

/**
 * Allowlist evaluation: an omitted or empty include list admits every path;
 * otherwise a path must match at least one non-empty pattern.
 */
export function isIncluded(path: string, patterns: readonly string[]): boolean {
	if (patterns.length === 0) {
		return true;
	}
	for (const pattern of patterns) {
		if (pattern.length > 0 && matchesGlob(path, pattern)) {
			return true;
		}
	}
	return false;
}

/**
 * Ordered ignore evaluation: later patterns win and `!` re-includes a path.
 */
export function isIgnored(path: string, patterns: readonly string[]): boolean {
	let ignored = false;
	for (const rawPattern of patterns) {
		const negated = rawPattern.startsWith("!");
		const pattern = negated ? rawPattern.slice(1) : rawPattern;
		if (pattern.length === 0) {
			continue;
		}
		if (matchesGlob(path, pattern)) {
			ignored = !negated;
		}
	}
	return ignored;
}
