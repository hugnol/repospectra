import type { Confidence, Route } from "../../../manifest/schema.ts";
import { compareStrings } from "./common.ts";

/**
 * Rust route extractors for axum, actix-web, and Rocket.
 *
 * Source text is scanned as text only (no compilation, no macros expanded):
 * - axum: `.route("/path", get(handler))` and method companions.
 * - actix-web/Rocket: `#[get("/path")]`-style attribute macros and actix
 *   `#[route("/path", method = "GET")]` attributes.
 *
 * String literals are `medium` confidence; dynamic expressions/constants are
 * `low` confidence with the path reduced to `:dynamic` so `--strict` can drop
 * them. All routes are `basis: "heuristic"`. Comments are masked first so
 * commented-out routes are ignored.
 */

const AXUM_ROUTE =
	/\.\s*route\s*\(\s*(?:"([^"\\\n]*)"|([^,\n]{1,240}?))\s*,\s*(?:[A-Za-z_][\w]*::)*(get|post|put|delete|patch|head|options|any|trace)\s*\(/g;

const ATTR_METHOD =
	/#\s*\[\s*(get|post|put|delete|patch|head|options)\s*\(\s*(?:"([^"\\\n]*)"|([^)\n]*?))\s*\)\s*\]/g;

const ATTR_ROUTE = /#\s*\[\s*route\s*\(([^)\n]*)\)\s*\]/g;

const ROUTE_METHOD_ATTR = /method\s*=\s*"([A-Za-z]+)"/g;

const TEST_MODULE_START = /#\s*\[\s*cfg\s*\(\s*test\s*\)\s*\]/;

function isIdentChar(value: string | undefined): boolean {
	return value !== undefined && /[A-Za-z0-9_]/.test(value);
}

/** Blank out Rust comments while preserving string literals and newlines. */
export function maskRustComments(text: string): string {
	let out = "";
	let index = 0;
	while (index < text.length) {
		const character = text[index] ?? "";
		const next = text[index + 1];
		if (character === "/" && next === "/") {
			index += 2;
			while (index < text.length && text[index] !== "\n") {
				out += " ";
				index += 1;
			}
			continue;
		}
		if (character === "/" && next === "*") {
			let depth = 1;
			out += "  ";
			index += 2;
			while (index < text.length && depth > 0) {
				const current = text[index] ?? "";
				const following = text[index + 1];
				if (current === "/" && following === "*") {
					depth += 1;
					out += "  ";
					index += 2;
					continue;
				}
				if (current === "*" && following === "/") {
					depth -= 1;
					out += "  ";
					index += 2;
					continue;
				}
				out += current === "\n" ? "\n" : " ";
				index += 1;
			}
			continue;
		}
		if (character === '"') {
			out += character;
			index += 1;
			while (index < text.length) {
				const current = text[index] ?? "";
				out += current;
				index += 1;
				if (current === "\\" && index < text.length) {
					out += text[index] ?? "";
					index += 1;
					continue;
				}
				if (current === '"') {
					break;
				}
			}
			continue;
		}
		if (character === "r" && (next === '"' || next === "#")) {
			let cursor = index + 1;
			let hashes = 0;
			while (text[cursor] === "#") {
				hashes += 1;
				cursor += 1;
			}
			if (text[cursor] === '"') {
				const terminator = `"${"#".repeat(hashes)}`;
				const end = text.indexOf(terminator, cursor + 1);
				if (end !== -1) {
					out += text.slice(index, end + terminator.length);
					index = end + terminator.length;
					continue;
				}
			}
		}
		if (
			character === "'" &&
			next !== undefined &&
			(next === "\\" || isIdentChar(next))
		) {
			// Character literal (avoid treating Rust lifetimes like `'a` as
			// strings: lifetimes have no closing quote on the same token).
			if (next === "\\") {
				const end = text.indexOf("'", index + 2);
				if (end !== -1 && end - index <= 10) {
					out += text.slice(index, end + 1);
					index = end + 1;
					continue;
				}
			} else if (text[index + 2] === "'") {
				out += text.slice(index, index + 3);
				index += 3;
				continue;
			}
		}
		out += character;
		index += 1;
	}
	return out;
}

function lineNumberAt(text: string, index: number): number {
	let line = 1;
	for (let cursor = 0; cursor < index; cursor += 1) {
		if (text[cursor] === "\n") {
			line += 1;
		}
	}
	return line;
}

function makeRoute(
	method: string,
	routePath: string,
	source: string,
	framework: string,
	confidence: Confidence,
): Route {
	return {
		method: method.toUpperCase(),
		path: routePath,
		source,
		framework,
		confidence,
		basis: "heuristic",
	};
}

function normalizeDynamicPath(raw: string | undefined): string {
	if (raw === undefined) {
		return ":dynamic";
	}
	return ":dynamic";
}

interface FrameworkSignals {
	axum: boolean;
	actix: boolean;
	rocket: boolean;
}

function detectFrameworkSignals(masked: string): FrameworkSignals {
	return {
		axum: /\b(?:use\s+axum\b|axum\s*::)/.test(masked),
		actix:
			/\b(?:use\s+actix_web\b|actix_web\s*::|extern\s+crate\s+actix_web)/.test(
				masked,
			),
		rocket: /\b(?:use\s+rocket\b|rocket\s*::|extern\s+crate\s+rocket)/.test(
			masked,
		),
	};
}

export function scanRoutes(relativePath: string, text: string): Route[] {
	const masked = maskRustComments(text);
	const testModuleIndex = masked.search(TEST_MODULE_START);
	// Line numbers are computed on the retained prefix, which matches the
	// original file line numbering exactly.
	const visible =
		testModuleIndex === -1 ? masked : masked.slice(0, testModuleIndex);
	const signals = detectFrameworkSignals(masked);
	const routes: Route[] = [];

	if (signals.axum) {
		for (const match of visible.matchAll(AXUM_ROUTE)) {
			const staticPath = match[1];
			const dynamicRaw = match[2];
			const methodRaw = (match[3] ?? "get").toLowerCase();
			const method = methodRaw === "any" ? "ALL" : methodRaw;
			const hasStatic = staticPath !== undefined;
			const routePath = hasStatic
				? staticPath
				: normalizeDynamicPath(dynamicRaw);
			const confidence: Confidence = hasStatic ? "medium" : "low";
			const index = match.index ?? 0;
			routes.push(
				makeRoute(
					method,
					routePath,
					`${relativePath}:${lineNumberAt(visible, index)}`,
					"axum",
					confidence,
				),
			);
		}
	}

	const attributeFramework = signals.actix
		? "actix-web"
		: signals.rocket
			? "rocket"
			: null;
	if (attributeFramework !== null) {
		for (const match of visible.matchAll(ATTR_METHOD)) {
			const methodRaw = (match[1] ?? "get").toLowerCase();
			const staticPath = match[2];
			const dynamicRaw = match[3];
			const hasStatic = staticPath !== undefined;
			const routePath = hasStatic
				? staticPath
				: normalizeDynamicPath(dynamicRaw);
			const confidence: Confidence = hasStatic ? "medium" : "low";
			const index = match.index ?? 0;
			routes.push(
				makeRoute(
					methodRaw,
					routePath,
					`${relativePath}:${lineNumberAt(visible, index)}`,
					attributeFramework,
					confidence,
				),
			);
		}
	}

	if (signals.actix) {
		for (const match of visible.matchAll(ATTR_ROUTE)) {
			const inner = match[1] ?? "";
			const pathMatch = /^\s*(?:"([^"\\\n]*)"|([^,\n]+?))\s*(?:,|$)/.exec(
				inner,
			);
			if (pathMatch === null) {
				continue;
			}
			const staticPath = pathMatch[1];
			const dynamicRaw = pathMatch[2];
			const hasStatic = staticPath !== undefined;
			const routePath = hasStatic
				? staticPath
				: normalizeDynamicPath(dynamicRaw);
			const confidence: Confidence = hasStatic ? "medium" : "low";
			const methods = [...inner.matchAll(ROUTE_METHOD_ATTR)].map(
				(entry) => entry[1] ?? "GET",
			);
			const effectiveMethods = methods.length > 0 ? methods : ["GET"];
			const index = match.index ?? 0;
			const source = `${relativePath}:${lineNumberAt(visible, index)}`;
			for (const method of effectiveMethods) {
				routes.push(
					makeRoute(method, routePath, source, "actix-web", confidence),
				);
			}
		}
	}

	const seen = new Set<string>();
	return routes
		.filter((route) => {
			const key = `${route.method}\u0000${route.path}\u0000${route.source}\u0000${route.framework}`;
			if (seen.has(key)) {
				return false;
			}
			seen.add(key);
			return true;
		})
		.sort(
			(left, right) =>
				compareStrings(left.path, right.path) ||
				compareStrings(left.method, right.method) ||
				compareStrings(left.source, right.source) ||
				compareStrings(left.framework, right.framework),
		);
}
