import type { Confidence, Route } from "../../../manifest/schema.ts";
import { joinRoutePrefix } from "../../../util/route-prefix.ts";
import { compareStrings } from "./common.ts";

/**
 * Python route extractors for FastAPI and Flask.
 *
 * Decorators are scanned as text (never imported/executed):
 * - FastAPI/Flask method decorators `@app.get("/path")`, `@router.post(...)`.
 * - Flask `@app.route("/path", methods=["GET", "POST"])`.
 * - Static `APIRouter(prefix=...)` / `Blueprint(..., url_prefix=...)` prefixes
 *   are composed onto routes declared on that variable.
 *
 * String literals are `medium` confidence; dynamic expressions/constants are
 * `low` confidence with the path reduced to `:dynamic` (plus a known prefix).
 * All routes are `basis: "heuristic"`. Comments and docstrings are masked
 * before scanning so commented-out decorators are ignored.
 */

const METHOD_DECORATOR =
	/^[ \t]*@\s*([A-Za-z_][\w.]*)\.(get|post|put|delete|patch|options|head|trace)\([ \t]*(?:"([^"\\\n]*)"|'([^'\\\n]*)'|([^,\n)]*))/gm;

const ROUTE_DECORATOR =
	/^[ \t]*@\s*([A-Za-z_][\w.]*)\.route\([ \t]*(?:"([^"\\\n]*)"|'([^'\\\n]*)'|([^,\n)]*))([^\n]*)/gm;

const ROUTER_ASSIGNMENT =
	/\b([A-Za-z_]\w*)\s*=\s*(?:fastapi\.)?APIRouter\s*\(([^)]*)\)/g;

const BLUEPRINT_ASSIGNMENT =
	/\b([A-Za-z_]\w*)\s*=\s*(?:flask\.)?Blueprint\s*\(([^)]*)\)/g;

const APP_ASSIGNMENT = /\b([A-Za-z_]\w*)\s*=\s*(?:fastapi\.)?FastAPI\s*\(/g;

const FLASK_APP_ASSIGNMENT = /\b([A-Za-z_]\w*)\s*=\s*(?:flask\.)?Flask\s*\(/g;

const PREFIX_ARG = /prefix\s*=\s*["']([^"']*)["']/;
const URL_PREFIX_ARG = /url_prefix\s*=\s*["']([^"']*)["']/;

/** Blank Python comments and triple-quoted docstrings, preserving lines. */
export function maskPython(text: string): string {
	let out = "";
	let index = 0;
	while (index < text.length) {
		const character = text[index] ?? "";
		if (character === "#") {
			while (index < text.length && text[index] !== "\n") {
				out += " ";
				index += 1;
			}
			continue;
		}
		if (character === '"' || character === "'") {
			const triple =
				text[index + 1] === character && text[index + 2] === character;
			if (triple) {
				const quote = character.repeat(3);
				out += quote;
				index += 3;
				while (index < text.length) {
					if (text.startsWith(quote, index)) {
						out += quote;
						index += 3;
						break;
					}
					const current = text[index] ?? "";
					if (current === "\\" && index + 1 < text.length) {
						out += text[index + 1] === "\n" ? "\n" : " ";
						index += 2;
						continue;
					}
					out += current === "\n" ? "\n" : " ";
					index += 1;
				}
				continue;
			}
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
				if (current === character) {
					break;
				}
				if (current === "\n") {
					break;
				}
			}
			continue;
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

function receiverName(raw: string): string {
	const parts = raw.split(".");
	return parts[parts.length - 1] ?? raw;
}

function joinPrefix(prefix: string | null, routePath: string): string {
	const normalizedPrefix =
		prefix === null || prefix === "/" ? "" : prefix.replace(/\/+$/, "");
	if (routePath === "/" || routePath.length === 0) {
		return normalizedPrefix.length > 0 ? normalizedPrefix : "/";
	}
	const normalizedPath = routePath.startsWith("/")
		? routePath
		: `/${routePath}`;
	const joined = `${normalizedPrefix}${normalizedPath}`;
	return joined.length === 0 ? "/" : joined;
}

function dynamicPath(prefix: string | null): string {
	const base = joinPrefix(prefix, "/:dynamic");
	return base;
}

export interface RouteScanOptions {
	mountPrefixesFor?(receiver: string): string[];
}

export function scanRoutes(
	relativePath: string,
	text: string,
	options: RouteScanOptions = {},
): Route[] {
	const masked = maskPython(text);
	const fastapiSignal = /\b(?:from\s+fastapi\b|import\s+fastapi\b)/.test(
		masked,
	);
	const flaskSignal = /\b(?:from\s+flask\b|import\s+flask\b)/.test(masked);
	if (!fastapiSignal && !flaskSignal) {
		return [];
	}

	const prefixes = new Map<string, string>();
	const receiverFramework = new Map<string, string>();

	for (const match of masked.matchAll(ROUTER_ASSIGNMENT)) {
		const name = match[1];
		const args = match[2] ?? "";
		if (name !== undefined) {
			receiverFramework.set(name, "fastapi");
			const prefixMatch = PREFIX_ARG.exec(args);
			if (prefixMatch?.[1] !== undefined) {
				prefixes.set(name, prefixMatch[1]);
			}
		}
	}
	for (const match of masked.matchAll(BLUEPRINT_ASSIGNMENT)) {
		const name = match[1];
		const args = match[2] ?? "";
		if (name !== undefined) {
			receiverFramework.set(name, "flask");
			const prefixMatch = URL_PREFIX_ARG.exec(args);
			if (prefixMatch?.[1] !== undefined) {
				prefixes.set(name, prefixMatch[1]);
			}
		}
	}
	for (const match of masked.matchAll(APP_ASSIGNMENT)) {
		const name = match[1];
		if (name !== undefined && !receiverFramework.has(name)) {
			receiverFramework.set(name, "fastapi");
		}
	}
	for (const match of masked.matchAll(FLASK_APP_ASSIGNMENT)) {
		const name = match[1];
		if (name !== undefined && !receiverFramework.has(name)) {
			receiverFramework.set(name, "flask");
		}
	}

	const defaultFramework = fastapiSignal
		? "fastapi"
		: flaskSignal
			? "flask"
			: null;
	const frameworkFor = (receiverRaw: string): string | null => {
		const name = receiverName(receiverRaw);
		return receiverFramework.get(name) ?? defaultFramework;
	};

	const routes: Route[] = [];
	const mountPrefixesFor = options.mountPrefixesFor ?? (() => [""]);
	const pushRoute = (
		method: string,
		routePath: string,
		source: string,
		framework: string,
		confidence: Confidence,
		receiver: string,
	): void => {
		for (const externalPrefix of mountPrefixesFor(receiver)) {
			routes.push(
				makeRoute(
					method,
					joinRoutePrefix(externalPrefix, routePath),
					source,
					framework,
					confidence,
				),
			);
		}
	};
	for (const match of masked.matchAll(METHOD_DECORATOR)) {
		const receiver = match[1] ?? "";
		const method = (match[2] ?? "get").toLowerCase();
		const staticPath = match[3] ?? match[4];
		const framework = frameworkFor(receiver);
		if (framework === null) {
			continue;
		}
		const name = receiverName(receiver);
		const prefix = prefixes.get(name) ?? null;
		const hasStatic = staticPath !== undefined;
		const routePath = hasStatic
			? joinPrefix(prefix, staticPath)
			: dynamicPath(prefix);
		const confidence: Confidence = hasStatic ? "medium" : "low";
		const index = match.index ?? 0;
		pushRoute(
			method,
			routePath,
			`${relativePath}:${lineNumberAt(masked, index)}`,
			framework,
			confidence,
			name,
		);
	}

	for (const match of masked.matchAll(ROUTE_DECORATOR)) {
		const receiver = match[1] ?? "";
		const framework = frameworkFor(receiver);
		if (framework === null) {
			continue;
		}
		const staticPath = match[2] ?? match[3];
		const trailing = match[5] ?? "";
		const name = receiverName(receiver);
		const prefix = prefixes.get(name) ?? null;
		const hasStatic = staticPath !== undefined;
		const routePath = hasStatic
			? joinPrefix(prefix, staticPath)
			: dynamicPath(prefix);
		const confidence: Confidence = hasStatic ? "medium" : "low";
		const methodsMatch = /methods\s*=\s*[[{]([^\]}]*)[\]}]/.exec(trailing);
		const methods =
			methodsMatch === null
				? ["GET"]
				: [...(methodsMatch[1] ?? "").matchAll(/["']([A-Za-z]+)["']/g)].map(
						(entry) => (entry[1] ?? "GET").toUpperCase(),
					);
		const effectiveMethods = methods.length > 0 ? methods : ["GET"];
		const index = match.index ?? 0;
		const source = `${relativePath}:${lineNumberAt(masked, index)}`;
		for (const method of effectiveMethods) {
			pushRoute(method, routePath, source, framework, confidence, name);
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
