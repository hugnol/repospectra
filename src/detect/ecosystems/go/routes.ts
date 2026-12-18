import type { Confidence, Route } from "../../../manifest/schema.ts";
import { compareStrings } from "./common.ts";

/**
 * Go route extractors for gin, echo, chi, fiber, gorilla/mux, and net/http.
 *
 * Scanned as text only (no compilation):
 * - router method calls (`r.GET("/x", ...)`, `r.Get("/x", ...)`, etc.) when a
 *   router framework import is present and the receiver is a known router
 *   variable, optionally composed with static `.Group("/prefix")` groups.
 * - gorilla/mux `HandleFunc(...).Methods("GET", ...)`.
 * - net/http `HandleFunc("GET /x", ...)` and method-less patterns.
 *
 * String literals are `medium` confidence; dynamic expressions/constants are
 * `low` confidence with the path reduced to `:dynamic` so `--strict` can drop
 * them. All routes are `basis: "heuristic"`.
 */

const FRAMEWORK_IMPORTS: Array<{ framework: string; pattern: RegExp }> = [
	{ framework: "gin", pattern: /github\.com\/gin-gonic\/gin/ },
	{ framework: "echo", pattern: /github\.com\/labstack\/echo/ },
	{ framework: "fiber", pattern: /github\.com\/gofiber\/fiber/ },
	{ framework: "chi", pattern: /github\.com\/go-chi\/chi/ },
];

const GORILLA_IMPORT = /github\.com\/gorilla\/mux/;
const NET_HTTP_IMPORT = /(?:^|[\s"`(])net\/http(?:[\s"`)]|$)/;

const ROUTER_ASSIGNMENT =
	/\b([A-Za-z_]\w*)\s*:?=\s*(?:gin|echo|chi|fiber|mux|http)?\.?\s*(?:Default|New|NewRouter|NewServeMux)\s*\(/g;

const ROUTER_PARAM =
	/\b([A-Za-z_]\w*)\s+\*?(?:gin\.Engine|echo\.Echo|chi\.Router|fiber\.App|mux\.Router)\b/g;

const GROUP_ASSIGNMENT =
	/\b([A-Za-z_]\w*)\s*:=\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*\.Group\s*\(\s*(?:"([^"\\\n]*)"|`([^`\\\n]*)`|([^,\n)]*))/g;

const ROUTE_CALL =
	/\b([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*\.\s*(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS|ANY|ALL|Get|Post|Put|Delete|Patch|Head|Options|Any|All)\s*\(\s*(?:"([^"\\\n]*)"|`([^`\\\n]*)`|([^,\n)]*))/g;

const GORILLA_HANDLE =
	/\b([A-Za-z_]\w*)\s*\.\s*(?:HandleFunc|Handle)\s*\(\s*(?:"([^"\\\n]*)"|`([^`\\\n]*)`)\s*,\s*([^\n]*)/g;

const NET_HTTP_HANDLE =
	/\b([A-Za-z_]\w*)\s*\.\s*(?:HandleFunc|Handle)\s*\(\s*(?:"([^"\\\n]*)"|`([^`\\\n]*)`|([^,\n)]*))/g;

const HTTP_METHOD_PREFIX =
	/^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS|CONNECT|TRACE)\s+(\/.*)$/;

/** Blank Go comments while preserving strings and newlines. */
export function maskGoComments(text: string): string {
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
			out += "  ";
			index += 2;
			while (index < text.length) {
				if (text[index] === "*" && text[index + 1] === "/") {
					out += "  ";
					index += 2;
					break;
				}
				out += text[index] === "\n" ? "\n" : " ";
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
		if (character === "`") {
			out += character;
			index += 1;
			while (index < text.length) {
				const current = text[index] ?? "";
				out += current;
				index += 1;
				if (current === "`") {
					break;
				}
			}
			continue;
		}
		if (character === "'") {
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
				if (current === "'") {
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
	return `${normalizedPrefix}${normalizedPath}` || "/";
}

function dynamicPath(prefix: string | null): string {
	return joinPrefix(prefix, "/:dynamic");
}

function normalizeMethod(raw: string): string {
	const upper = raw.toUpperCase();
	return upper === "ANY" || upper === "ALL" ? "ALL" : upper;
}

const SEED_RECEIVERS = new Set([
	"r",
	"router",
	"app",
	"e",
	"engine",
	"api",
	"server",
	"mux",
	"group",
]);

export function scanRoutes(relativePath: string, text: string): Route[] {
	const masked = maskGoComments(text);
	const routerFramework =
		FRAMEWORK_IMPORTS.find((entry) => entry.pattern.test(masked))?.framework ??
		null;
	const gorillaSignal = GORILLA_IMPORT.test(masked);
	const netHttpSignal = NET_HTTP_IMPORT.test(masked);
	if (routerFramework === null && !gorillaSignal && !netHttpSignal) {
		return [];
	}

	const receiverSet = new Set<string>(SEED_RECEIVERS);
	for (const match of masked.matchAll(ROUTER_ASSIGNMENT)) {
		if (match[1] !== undefined) {
			receiverSet.add(match[1]);
		}
	}
	for (const match of masked.matchAll(ROUTER_PARAM)) {
		if (match[1] !== undefined) {
			receiverSet.add(match[1]);
		}
	}

	const prefixes = new Map<string, string>();
	for (const match of masked.matchAll(GROUP_ASSIGNMENT)) {
		const variable = match[1];
		const parentRaw = match[2] ?? "";
		const staticPath = match[3] ?? match[4];
		if (variable === undefined || staticPath === undefined) {
			continue;
		}
		const parentName = receiverName(parentRaw);
		const parentPrefix = prefixes.get(parentName) ?? null;
		const combined = joinPrefix(parentPrefix, staticPath);
		prefixes.set(variable, combined);
		receiverSet.add(variable);
	}

	const routes: Route[] = [];

	if (routerFramework !== null) {
		for (const match of masked.matchAll(ROUTE_CALL)) {
			const receiverRaw = match[1] ?? "";
			const receiver = receiverName(receiverRaw);
			if (!receiverSet.has(receiver) && !prefixes.has(receiver)) {
				continue;
			}
			const method = normalizeMethod(match[2] ?? "GET");
			const staticPath = match[3] ?? match[4];
			const hasStatic = staticPath !== undefined;
			const prefix = prefixes.get(receiver) ?? null;
			const routePath = hasStatic
				? joinPrefix(prefix, staticPath)
				: dynamicPath(prefix);
			const confidence: Confidence = hasStatic ? "medium" : "low";
			const index = match.index ?? 0;
			routes.push(
				makeRoute(
					method,
					routePath,
					`${relativePath}:${lineNumberAt(masked, index)}`,
					routerFramework,
					confidence,
				),
			);
		}
	}

	if (gorillaSignal) {
		for (const match of masked.matchAll(GORILLA_HANDLE)) {
			const staticPath = match[2] ?? match[3];
			if (staticPath === undefined) {
				continue;
			}
			const rest = match[4] ?? "";
			const methodsMatch = /\.Methods\s*\(([^)]*)\)/.exec(rest);
			const methods =
				methodsMatch === null
					? ["ALL"]
					: [...(methodsMatch[1] ?? "").matchAll(/["']([A-Za-z]+)["']/g)].map(
							(entry) => normalizeMethod(entry[1] ?? "ALL"),
						);
			const effectiveMethods = methods.length > 0 ? methods : ["ALL"];
			const index = match.index ?? 0;
			const source = `${relativePath}:${lineNumberAt(masked, index)}`;
			for (const method of effectiveMethods) {
				routes.push(
					makeRoute(
						method,
						joinPrefix(null, staticPath),
						source,
						"gorilla-mux",
						"medium",
					),
				);
			}
		}
	}

	if (netHttpSignal && !gorillaSignal) {
		for (const match of masked.matchAll(NET_HTTP_HANDLE)) {
			const receiver = match[1] ?? "";
			if (
				!receiverSet.has(receiver) &&
				!["http", "mux", "srv", "server", "sm"].includes(receiver)
			) {
				continue;
			}
			const staticPattern = match[2] ?? match[3];
			let method = "ALL";
			let routePath: string;
			let confidence: Confidence;
			if (staticPattern === undefined) {
				routePath = ":dynamic";
				confidence = "low";
			} else {
				const prefixed = HTTP_METHOD_PREFIX.exec(staticPattern);
				if (prefixed !== null) {
					method = prefixed[1] ?? "ALL";
					routePath = prefixed[2] ?? "/";
				} else {
					routePath = joinPrefix(null, staticPattern);
				}
				confidence = "medium";
			}
			const index = match.index ?? 0;
			routes.push(
				makeRoute(
					method,
					routePath,
					`${relativePath}:${lineNumberAt(masked, index)}`,
					"net/http",
					confidence,
				),
			);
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
