import path from "node:path";
import type { Confidence, Route } from "../../../manifest/schema.ts";
import { isDeniedPath } from "../../../util/deny.ts";
import {
	combineRoutePrefixes,
	joinRoutePrefix,
} from "../../../util/route-prefix.ts";
import { FileTooLargeError } from "../../files.ts";
import { compareStrings, createOwnership, joinPath } from "../../ownership.ts";
import type { DetectorContext } from "../../registry.ts";
import { isNodeNonProductSource } from "./common.ts";
import { type PackageJson, packageDependencyNames } from "./package-json.ts";

/**
 * Node route extractors.
 *
 * - Hono/Express: regex over `app/router`-like receivers, static string paths
 *   are `medium` confidence. Template literals with `${...}` are emitted with
 *   the interpolation replaced by `:param` and `low` confidence so `--strict`
 *   drops them. Dynamic concatenation is not detected.
 * - Next.js file routes: App Router `page`/`route` and Pages Router
 *   `pages/**` (including `pages/api/**`). Requires a `next` dependency or a
 *   `next.config.*` file.
 * - TanStack Router file routes: `src/routes/**` (or `routes/**`), requiring a
 *   `@tanstack/*-router` dependency.
 *
 * All routes are heuristic; `source` is a repo-relative `path:line` (file
 * routes use line 1).
 */

export interface RouteComponent {
	id: string;
	dir: string;
	pkg: PackageJson | null;
}

const ROUTE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx"]);

const APP_RECEIVER_NAMES = new Set([
	"app",
	"router",
	"server",
	"api",
	"route",
	"routes",
	"hono",
	"express",
]);

const EXPRESS_ROUTE =
	/(?:(?<![\w$])((?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*)|(\)))\s*\.\s*(get|post|put|patch|delete|options|head|all)\s*\(\s*(?:"([^"\\\n]*)"|'([^'\\\n]*)'|`([^`\\\n]*)`)/g;

const EXPORTED_METHOD =
	/export\s+(?:async\s+)?(?:function|const|let|var)\s+(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\b/g;

const ROUTER_ASSIGNMENT =
	/(?:\b(?:const|let|var)\s+)?([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*(?:new\s+)?(?:express\.)?Router\s*\(/g;

const EXPORT_LIST = /\bexport\s*\{([^}]*)\}/g;
const EXPORT_DEFAULT_IDENTIFIER =
	/\bexport\s+default\s+([A-Za-z_$][\w$]*)\s*;?/g;
const CJS_MODULE_EXPORTS = /\bmodule\.exports\s*=\s*([A-Za-z_$][\w$]*)\s*;?/g;
const CJS_NAMED_EXPORT =
	/\b(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*;?/g;
const ESM_IMPORT = /\bimport\s+([^;]*?)\s+from\s+["']([^"']+)["']/g;
const CJS_REQUIRE =
	/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*|\{[^}]+\})\s*=\s*require\s*\(\s*["']([^"']+)["']\s*\)/g;
const EXPRESS_MOUNT =
	/\b([A-Za-z_$][\w$]*)\s*\.\s*use\s*\(\s*(?:"([^"\\\n]*)"|'([^'\\\n]*)'|`([^`\\\n]*)`)\s*,\s*([A-Za-z_$][\w$]*)\s*\)/g;
const MODULE_EXTENSIONS = [
	".ts",
	".tsx",
	".mts",
	".cts",
	".js",
	".jsx",
	".mjs",
	".cjs",
];

const NEXT_CONFIG_FILES = [
	"next.config.js",
	"next.config.mjs",
	"next.config.cjs",
	"next.config.ts",
];

function extensionOf(relativePath: string): string {
	const dot = relativePath.lastIndexOf(".");
	return dot === -1 ? "" : relativePath.slice(dot);
}

function isAppReceiver(receiver: string): boolean {
	if (receiver === ")") {
		return true;
	}
	const last = receiver.split(".").pop() ?? "";
	const lower = last.toLowerCase();
	return (
		APP_RECEIVER_NAMES.has(lower) ||
		lower.endsWith("router") ||
		lower.endsWith("app")
	);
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

function route(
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

function componentFramework(pkg: PackageJson | null): string | null {
	const names = packageDependencyNames(pkg);
	if (names.has("hono")) {
		return "hono";
	}
	if (names.has("express")) {
		return "express";
	}
	return null;
}

function fileFramework(text: string, fallback: string): string {
	const usesHono = /\bfrom\s+["']hono["']|require\(\s*["']hono["']\s*\)/.test(
		text,
	);
	const usesExpress =
		/\bfrom\s+["']express["']|require\(\s*["']express["']\s*\)/.test(text);
	if (usesHono && !usesExpress) {
		return "hono";
	}
	if (usesExpress && !usesHono) {
		return "express";
	}
	return fallback;
}

function normalizeTemplatePath(value: string): {
	path: string;
	confidence: Confidence;
} {
	if (!value.includes("${")) {
		return { path: value, confidence: "medium" };
	}
	const normalized = value.replace(/\$\{[^}]*\}/g, ":param");
	return { path: normalized, confidence: "low" };
}

interface ExpressImportBinding {
	file: string;
	imported: string;
}

interface ExpressMountDirective {
	sourceFile: string;
	sourceReceiver: string;
	prefix: string;
	targetSymbol: string;
}

interface ExpressModuleInfo {
	routerVars: Set<string>;
	exports: Map<string, string>;
	imports: Map<string, ExpressImportBinding>;
	mounts: ExpressMountDirective[];
}

interface ExpressMountEdge {
	sourceKey: string;
	prefix: string;
}

interface ExpressMountResolver {
	prefixesFor(file: string, receiver: string): string[];
}

function moduleKey(file: string, receiver: string): string {
	return `${file}\u0000${receiver}`;
}

function resolveModuleFile(
	fromFile: string,
	specifier: string,
	files: ReadonlySet<string>,
): string | null {
	if (!specifier.startsWith(".")) {
		return null;
	}
	const baseDir = path.posix.dirname(fromFile);
	const joined =
		baseDir === "." ? specifier : path.posix.join(baseDir, specifier);
	const normalized = path.posix.normalize(joined).replace(/^\.\//, "");
	if (
		normalized.length === 0 ||
		normalized === ".." ||
		normalized.startsWith("../") ||
		normalized.startsWith("/")
	) {
		return null;
	}
	const candidates: string[] = [];
	const extension = path.posix.extname(normalized);
	if (extension.length > 0) {
		const stem = normalized.slice(0, -extension.length);
		for (const candidateExt of MODULE_EXTENSIONS) {
			candidates.push(`${stem}${candidateExt}`);
		}
		for (const candidateExt of MODULE_EXTENSIONS) {
			candidates.push(`${normalized}/index${candidateExt}`);
		}
	} else {
		for (const candidateExt of MODULE_EXTENSIONS) {
			candidates.push(`${normalized}${candidateExt}`);
		}
		for (const candidateExt of MODULE_EXTENSIONS) {
			candidates.push(`${normalized}/index${candidateExt}`);
		}
	}
	candidates.push(normalized);
	for (const candidate of candidates) {
		if (files.has(candidate)) {
			return candidate;
		}
	}
	return null;
}

function registerImport(
	info: ExpressModuleInfo,
	fromFile: string,
	files: ReadonlySet<string>,
	local: string,
	imported: string,
	specifier: string,
): void {
	const targetFile = resolveModuleFile(fromFile, specifier, files);
	if (targetFile === null) {
		return;
	}
	info.imports.set(local, { file: targetFile, imported });
}

function parseNamedBindings(
	inner: string,
	separator: "as" | ":" = "as",
): Array<{ imported: string; local: string }> {
	const result: Array<{ imported: string; local: string }> = [];
	for (const rawPart of inner.split(",")) {
		let part = rawPart.trim();
		if (part.length === 0) {
			continue;
		}
		if (part.startsWith("type ")) {
			part = part.slice("type ".length).trim();
		}
		if (separator === "as") {
			const match = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(
				part,
			);
			if (match === null) {
				continue;
			}
			const imported = match[1] ?? "";
			const local = match[2] ?? imported;
			if (imported.length > 0 && local.length > 0) {
				result.push({ imported, local });
			}
		} else {
			const match = /^([A-Za-z_$][\w$]*)(?:\s*:\s*([A-Za-z_$][\w$]*))?$/.exec(
				part,
			);
			if (match === null) {
				continue;
			}
			const imported = match[1] ?? "";
			const local = match[2] ?? imported;
			if (imported.length > 0 && local.length > 0) {
				result.push({ imported, local });
			}
		}
	}
	return result;
}

function parseExpressModule(
	file: string,
	text: string,
	files: ReadonlySet<string>,
): ExpressModuleInfo {
	const routerVars = new Set<string>();
	for (const match of text.matchAll(ROUTER_ASSIGNMENT)) {
		const name = match[1];
		if (name !== undefined) {
			routerVars.add(name);
		}
	}
	const exports = new Map<string, string>();
	for (const match of text.matchAll(
		/\bexport\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g,
	)) {
		const name = match[1];
		if (name !== undefined && routerVars.has(name)) {
			exports.set(name, name);
		}
	}
	for (const match of text.matchAll(EXPORT_LIST)) {
		const inner = match[1] ?? "";
		for (const part of inner.split(",")) {
			const trimmed = part.trim();
			if (trimmed.length === 0 || trimmed.startsWith("type ")) {
				continue;
			}
			const matchLocal =
				/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(trimmed);
			if (matchLocal === null) {
				continue;
			}
			const local = matchLocal[1] ?? "";
			const exported = matchLocal[2] ?? local;
			if (local.length > 0 && exported.length > 0) {
				exports.set(exported, local);
			}
		}
	}
	for (const match of text.matchAll(EXPORT_DEFAULT_IDENTIFIER)) {
		const local = match[1];
		if (local !== undefined) {
			exports.set("default", local);
		}
	}
	for (const match of text.matchAll(CJS_MODULE_EXPORTS)) {
		const local = match[1];
		if (local !== undefined) {
			exports.set("default", local);
		}
	}
	for (const match of text.matchAll(CJS_NAMED_EXPORT)) {
		const exported = match[1];
		const local = match[2];
		if (exported !== undefined && local !== undefined) {
			exports.set(exported, local);
		}
	}

	const imports = new Map<string, ExpressImportBinding>();
	const info: ExpressModuleInfo = {
		routerVars,
		exports,
		imports,
		mounts: [],
	};
	for (const match of text.matchAll(ESM_IMPORT)) {
		const clause = (match[1] ?? "").trim();
		const specifier = match[2] ?? "";
		const braceIndex = clause.indexOf("{");
		const before = braceIndex === -1 ? clause : clause.slice(0, braceIndex);
		const defaultPart = before.replace(/,\s*$/, "").trim();
		if (
			defaultPart.length > 0 &&
			!defaultPart.includes("*") &&
			/^[A-Za-z_$][\w$]*$/.test(defaultPart)
		) {
			registerImport(info, file, files, defaultPart, "default", specifier);
		}
		if (braceIndex !== -1) {
			const close = clause.lastIndexOf("}");
			if (close > braceIndex) {
				const inner = clause.slice(braceIndex + 1, close);
				for (const binding of parseNamedBindings(inner)) {
					registerImport(
						info,
						file,
						files,
						binding.local,
						binding.imported,
						specifier,
					);
				}
			}
		}
	}
	for (const match of text.matchAll(CJS_REQUIRE)) {
		const binder = match[1] ?? "";
		const specifier = match[2] ?? "";
		if (binder.startsWith("{")) {
			const inner = binder.slice(1, binder.lastIndexOf("}"));
			for (const binding of parseNamedBindings(inner, ":")) {
				registerImport(
					info,
					file,
					files,
					binding.local,
					binding.imported,
					specifier,
				);
			}
		} else if (binder.length > 0) {
			registerImport(info, file, files, binder, "default", specifier);
		}
	}
	for (const match of text.matchAll(EXPRESS_MOUNT)) {
		const receiver = match[1] ?? "";
		const literal = match[2] ?? match[3] ?? match[4] ?? "";
		const backtick = match[4];
		if (backtick?.includes("${")) {
			continue;
		}
		const targetSymbol = match[5] ?? "";
		if (receiver.length === 0 || targetSymbol.length === 0) {
			continue;
		}
		info.mounts.push({
			sourceFile: file,
			sourceReceiver: receiver,
			prefix: literal,
			targetSymbol,
		});
	}
	return info;
}

function buildExpressMountResolver(
	files: ReadonlyMap<string, string>,
): ExpressMountResolver {
	const fileSet = new Set(files.keys());
	const infos = new Map<string, ExpressModuleInfo>();
	for (const [file, text] of files) {
		infos.set(file, parseExpressModule(file, text, fileSet));
	}

	const resolveExportReceiver = (
		file: string,
		exported: string,
		seen: Set<string>,
	): { file: string; receiver: string } | null => {
		const info = infos.get(file);
		if (info === undefined) {
			return null;
		}
		const seenKey = `${file}\u0000${exported}`;
		if (seen.has(seenKey)) {
			return null;
		}
		seen.add(seenKey);
		const local = info.exports.get(exported);
		if (local === undefined) {
			return info.routerVars.has(exported)
				? { file, receiver: exported }
				: null;
		}
		if (info.routerVars.has(local)) {
			return { file, receiver: local };
		}
		const binding = info.imports.get(local);
		if (binding !== undefined) {
			return resolveExportReceiver(binding.file, binding.imported, seen);
		}
		return null;
	};

	const incoming = new Map<string, ExpressMountEdge[]>();
	for (const [file, info] of infos) {
		for (const mount of info.mounts) {
			let target: { file: string; receiver: string } | null = null;
			if (info.routerVars.has(mount.targetSymbol)) {
				target = { file, receiver: mount.targetSymbol };
			} else {
				const binding = info.imports.get(mount.targetSymbol);
				if (binding !== undefined) {
					target = resolveExportReceiver(
						binding.file,
						binding.imported,
						new Set(),
					);
				}
			}
			if (target === null || !infos.has(target.file)) {
				continue;
			}
			const sourceKey = moduleKey(mount.sourceFile, mount.sourceReceiver);
			const targetKey = moduleKey(target.file, target.receiver);
			if (sourceKey === targetKey) {
				continue;
			}
			let bucket = incoming.get(targetKey);
			if (bucket === undefined) {
				bucket = [];
				incoming.set(targetKey, bucket);
			}
			bucket.push({ sourceKey, prefix: mount.prefix });
		}
	}

	const getChains = (key: string, stack: ReadonlySet<string>): string[] => {
		if (stack.has(key)) {
			return [""];
		}
		const edges = incoming.get(key);
		if (edges === undefined || edges.length === 0) {
			return [""];
		}
		const nextStack = new Set(stack);
		nextStack.add(key);
		const chains = new Set<string>();
		for (const edge of edges) {
			for (const outer of getChains(edge.sourceKey, nextStack)) {
				chains.add(combineRoutePrefixes(outer, edge.prefix));
			}
		}
		return [...chains].sort(compareStrings);
	};

	const cache = new Map<string, string[]>();
	return {
		prefixesFor(file: string, receiver: string): string[] {
			const key = moduleKey(file, receiver);
			const cached = cache.get(key);
			if (cached !== undefined) {
				return cached;
			}
			const chains = getChains(key, new Set());
			const result = chains.length > 0 ? chains : [""];
			cache.set(key, result);
			return result;
		},
	};
}

function extractExpressRoutes(
	text: string,
	relativePath: string,
	fallbackFramework: string,
	prefixesFor: (receiver: string) => string[] = () => [""],
): Route[] {
	const routes: Route[] = [];
	const framework = fileFramework(text, fallbackFramework);
	for (const match of text.matchAll(EXPRESS_ROUTE)) {
		const receiver = match[1] ?? match[2] ?? "";
		if (!isAppReceiver(receiver)) {
			continue;
		}
		const method = match[3] ?? "";
		const rawPath = match[4] ?? match[5] ?? match[6];
		if (method.length === 0 || rawPath === undefined || rawPath.length === 0) {
			continue;
		}
		const normalized = normalizeTemplatePath(rawPath);
		const receiverVar =
			receiver === ")" ? "" : (receiver.split(".").pop() ?? receiver);
		const prefixes = receiverVar.length > 0 ? prefixesFor(receiverVar) : [""];
		const index = match.index ?? 0;
		const source = `${relativePath}:${lineNumberAt(text, index)}`;
		for (const prefix of prefixes) {
			routes.push(
				route(
					method,
					joinRoutePrefix(prefix, normalized.path),
					source,
					framework,
					normalized.confidence,
				),
			);
		}
	}
	return routes;
}

function dynamicSegment(segment: string): string | null {
	if (/^\[\[\.\.\..+\]\]$/.test(segment) || /^\[\.\.\..+\]$/.test(segment)) {
		return "*";
	}
	if (/^\[.+\]$/.test(segment)) {
		return `:${segment.slice(1, -1)}`;
	}
	return segment;
}

function nextAppPath(segments: readonly string[]): string | null {
	const parts: string[] = [];
	for (const segment of segments) {
		if (segment.startsWith("(") && segment.endsWith(")")) {
			continue;
		}
		if (segment.startsWith("_")) {
			return null;
		}
		if (segment.startsWith("@")) {
			continue;
		}
		const mapped = dynamicSegment(segment);
		if (mapped === null) {
			return null;
		}
		if (mapped.length > 0) {
			parts.push(mapped);
		}
	}
	return `/${parts.join("/")}`;
}

function nextPagesPath(relativePath: string): string | null {
	const withoutExtension = relativePath.replace(/\.[^./]+$/, "");
	const parts = withoutExtension.split("/").filter((part) => part.length > 0);
	const last = parts[parts.length - 1];
	if (
		parts.length === 1 &&
		(last === "404" || last === "500" || last === "_error")
	) {
		return null;
	}
	if (last === "index") {
		parts.pop();
	}
	const mapped: string[] = [];
	for (const part of parts) {
		if (part.startsWith("_")) {
			return null;
		}
		const segment = dynamicSegment(part);
		if (segment === null) {
			return null;
		}
		if (segment.length > 0) {
			mapped.push(segment);
		}
	}
	return `/${mapped.join("/")}`;
}

function exportedMethods(text: string): string[] {
	const methods = new Set<string>();
	for (const match of text.matchAll(EXPORTED_METHOD)) {
		const method = match[1];
		if (method !== undefined) {
			methods.add(method);
		}
	}
	if (methods.size === 0) {
		return ["ALL"];
	}
	return [...methods].sort(compareStrings);
}

function hasNextDependency(
	context: DetectorContext,
	component: RouteComponent,
): boolean {
	if (packageDependencyNames(component.pkg).has("next")) {
		return true;
	}
	return NEXT_CONFIG_FILES.some((file) =>
		context.files.has(joinPath(component.dir, file)),
	);
}

function hasTanStackDependency(pkg: PackageJson | null): boolean {
	for (const name of packageDependencyNames(pkg)) {
		if (
			name === "@tanstack/router" ||
			name.startsWith("@tanstack/react-router") ||
			name.startsWith("@tanstack/solid-router") ||
			name.startsWith("@tanstack/vue-router")
		) {
			return true;
		}
	}
	return false;
}

function tanstackPath(relativePath: string): string | null {
	const withoutExtension = relativePath.replace(/\.[^./]+$/, "");
	const rawParts = withoutExtension
		.split("/")
		.flatMap((part) => part.split("."));
	const mapped: string[] = [];
	for (const part of rawParts) {
		if (part.length === 0 || part === "index" || part.startsWith("_")) {
			continue;
		}
		if (part === "$") {
			mapped.push("*");
			continue;
		}
		if (part.startsWith("$")) {
			mapped.push(`:${part.slice(1)}`);
			continue;
		}
		mapped.push(part);
	}
	return `/${mapped.join("/")}`;
}

async function safeRead(
	context: DetectorContext,
	relativePath: string,
): Promise<string | null> {
	try {
		return await context.read(relativePath);
	} catch (error) {
		if (error instanceof FileTooLargeError) {
			return null;
		}
		throw error;
	}
}

async function extractNextRoutes(
	context: DetectorContext,
	component: RouteComponent,
	relativePath: string,
	cache: Map<string, string | null>,
): Promise<Route[]> {
	const prefix = component.dir === "." ? "" : `${component.dir}/`;
	if (!relativePath.startsWith(prefix)) {
		return [];
	}
	const extension = extensionOf(relativePath);
	if (!ROUTE_EXTENSIONS.has(extension)) {
		return [];
	}
	const componentRelative = relativePath.slice(prefix.length);
	let segments = componentRelative.split("/");
	if (
		segments[0] === "src" &&
		(segments[1] === "app" || segments[1] === "pages")
	) {
		segments = segments.slice(1);
	}
	if (segments[0] !== "app" && segments[0] !== "pages") {
		return [];
	}
	const basename = segments[segments.length - 1] ?? "";
	const stem = basename.slice(0, -extension.length);

	if (segments[0] === "app") {
		if (stem !== "page" && stem !== "route") {
			return [];
		}
		const routePath = nextAppPath(segments.slice(1, -1));
		if (routePath === null) {
			return [];
		}
		const source = `${relativePath}:1`;
		if (stem === "page") {
			return [route("GET", routePath, source, "next", "medium")];
		}
		let text = cache.get(relativePath);
		if (text === undefined) {
			text = await safeRead(context, relativePath);
			cache.set(relativePath, text);
		}
		const methods = text === null ? ["ALL"] : exportedMethods(text);
		return methods.map((method) =>
			route(method, routePath, source, "next", "medium"),
		);
	}

	// pages router
	const pagesRelative = segments.slice(1).join("/");
	if (segments[1] === "api") {
		const routePath = nextPagesPath(pagesRelative);
		if (routePath === null) {
			return [];
		}
		let text = cache.get(relativePath);
		if (text === undefined) {
			text = await safeRead(context, relativePath);
			cache.set(relativePath, text);
		}
		const methods = text === null ? ["ALL"] : exportedMethods(text);
		const source = `${relativePath}:1`;
		return methods.map((method) =>
			route(method, routePath, source, "next", "medium"),
		);
	}

	const routePath = nextPagesPath(pagesRelative);
	if (routePath === null) {
		return [];
	}
	return [route("GET", routePath, `${relativePath}:1`, "next", "medium")];
}

async function extractTanStackRoutes(
	component: RouteComponent,
	ownedPaths: readonly string[],
): Promise<Route[]> {
	if (!hasTanStackDependency(component.pkg)) {
		return [];
	}
	const prefix = component.dir === "." ? "" : `${component.dir}/`;
	const sourcePrefix = `${prefix}src/routes/`;
	const plainPrefix = `${prefix}routes/`;
	const hasSourceRoutes = ownedPaths.some((path) =>
		path.startsWith(sourcePrefix),
	);
	const routesPrefix = hasSourceRoutes ? sourcePrefix : plainPrefix;
	const routes: Route[] = [];

	for (const relativePath of ownedPaths) {
		if (!relativePath.startsWith(routesPrefix)) {
			continue;
		}
		if (!ROUTE_EXTENSIONS.has(extensionOf(relativePath))) {
			continue;
		}
		const withinRoutes = relativePath.slice(routesPrefix.length);
		const basename = withinRoutes.split("/").pop() ?? "";
		const stem = basename.replace(/\.[^./]+$/, "");
		if (
			stem.startsWith("-") ||
			stem.startsWith("_") ||
			stem.startsWith("routeTree.gen")
		) {
			continue;
		}
		if (/\.(?:test|spec)$/.test(stem)) {
			continue;
		}
		const routePath = tanstackPath(withinRoutes);
		if (routePath === null) {
			continue;
		}
		routes.push(
			route("GET", routePath, `${relativePath}:1`, "tanstack-router", "medium"),
		);
	}
	return routes;
}

export async function detectRoutes(
	context: DetectorContext,
	components: readonly RouteComponent[],
): Promise<Map<string, Route[]>> {
	const owner = createOwnership(components.map((component) => component.dir));
	const ownedByComponent = new Map<string, string[]>();
	for (const component of components) {
		ownedByComponent.set(component.id, []);
	}
	for (const relativePath of context.files.paths) {
		const ownerId = owner(relativePath);
		if (ownerId === null) {
			continue;
		}
		ownedByComponent.get(ownerId)?.push(relativePath);
	}

	const result = new Map<string, Route[]>();
	const readCache = new Map<string, string | null>();

	for (const component of components) {
		const routes: Route[] = [];
		const ownedPaths = (ownedByComponent.get(component.id) ?? []).filter(
			(relativePath) => !isNodeNonProductSource(relativePath),
		);
		const fallbackFramework = componentFramework(component.pkg);

		if (fallbackFramework !== null) {
			let mountResolver: ExpressMountResolver | null = null;
			if (fallbackFramework === "express") {
				const expressFiles = new Map<string, string>();
				for (const relativePath of ownedPaths) {
					if (
						!ROUTE_EXTENSIONS.has(extensionOf(relativePath)) ||
						isDeniedPath(relativePath)
					) {
						continue;
					}
					let text = readCache.get(relativePath);
					if (text === undefined) {
						text = await safeRead(context, relativePath);
						readCache.set(relativePath, text);
					}
					if (text !== null) {
						expressFiles.set(relativePath, text);
					}
				}
				mountResolver = buildExpressMountResolver(expressFiles);
			}
			for (const relativePath of ownedPaths) {
				if (!ROUTE_EXTENSIONS.has(extensionOf(relativePath))) {
					continue;
				}
				if (isDeniedPath(relativePath)) {
					continue;
				}
				let text = readCache.get(relativePath);
				if (text === undefined) {
					text = await safeRead(context, relativePath);
					readCache.set(relativePath, text);
				}
				if (text === null) {
					continue;
				}
				const prefixesFor =
					mountResolver === null
						? () => [""]
						: (receiver: string) =>
								mountResolver.prefixesFor(relativePath, receiver);
				routes.push(
					...extractExpressRoutes(
						text,
						relativePath,
						fallbackFramework,
						prefixesFor,
					),
				);
			}
		}

		if (hasNextDependency(context, component)) {
			for (const relativePath of ownedPaths) {
				if (isDeniedPath(relativePath)) {
					continue;
				}
				routes.push(
					...(await extractNextRoutes(
						context,
						component,
						relativePath,
						readCache,
					)),
				);
			}
		}

		routes.push(...(await extractTanStackRoutes(component, ownedPaths)));

		result.set(component.id, routes);
	}

	return result;
}
