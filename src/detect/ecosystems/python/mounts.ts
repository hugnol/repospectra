import { combineRoutePrefixes } from "../../../util/route-prefix.ts";
import { compareStrings } from "../../ownership.ts";
import { maskPython } from "./routes.ts";

/**
 * FastAPI `include_router(..., prefix="/...")` mount resolver.
 *
 * Resolves common imports (`from pkg.routers import invoices`,
 * `from pkg.routers.invoices import router`, `import pkg.routers.invoices as
 * invoices`) to the router module file within the same component, then
 * composes static `prefix=` chains across nested includes. Routers that are
 * never included keep their unprefixed paths so existing behavior is stable.
 */

interface PythonImportBinding {
	kind: "module" | "symbol";
	file: string;
	symbol: string;
}

interface PythonIncludeDirective {
	sourceReceiver: string;
	prefix: string;
	routerExpr: string;
}

interface PythonModuleInfo {
	routers: Set<string>;
	imports: Map<string, PythonImportBinding>;
	includes: PythonIncludeDirective[];
}

interface PythonMountEdge {
	sourceKey: string;
	prefix: string;
}

export interface PythonMountResolver {
	prefixesFor(file: string, receiver: string): string[];
}

const FROM_IMPORT =
	/^[ \t]*from[ \t]+([A-Za-z_][\w.]*)[ \t]+import[ \t]+([^\n]+)/gm;
const IMPORT_AS =
	/^[ \t]*import[ \t]+([A-Za-z_][\w.]*)[ \t]+as[ \t]+([A-Za-z_]\w*)/gm;
const ROUTER_ASSIGNMENT =
	/^[ \t]*([A-Za-z_]\w*)\s*(?::[^=\n]+)?=\s*(?:fastapi\.)?(?:APIRouter|FastAPI)\s*\(/gm;
const INCLUDE_ROUTER =
	/([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*\.\s*include_router\s*\(([^)]*)\)/g;

function moduleKey(file: string, receiver: string): string {
	return `${file}\u0000${receiver}`;
}

function moduleNameFor(componentDir: string, file: string): string | null {
	let relative: string;
	if (componentDir === ".") {
		relative = file;
	} else if (file.startsWith(`${componentDir}/`)) {
		relative = file.slice(componentDir.length + 1);
	} else {
		return null;
	}
	let withoutExtension = relative.replace(/\.py$/i, "");
	if (withoutExtension.startsWith("src/")) {
		withoutExtension = withoutExtension.slice("src/".length);
	}
	const parts = withoutExtension.split("/");
	if (parts[parts.length - 1] === "__init__") {
		parts.pop();
	}
	if (parts.length === 0) {
		return null;
	}
	const moduleName = parts.join(".");
	return moduleName.length > 0 ? moduleName : null;
}

function normalizeImportList(raw: string): Array<{
	imported: string;
	local: string;
}> {
	let text = raw.trim();
	if (text.startsWith("(")) {
		text = text.slice(1);
	}
	const close = text.lastIndexOf(")");
	if (close !== -1) {
		text = text.slice(0, close);
	}
	const result: Array<{ imported: string; local: string }> = [];
	for (const rawPart of text.split(",")) {
		const part = rawPart.trim();
		if (part.length === 0 || part === "*") {
			continue;
		}
		const match = /^([A-Za-z_]\w*)(?:\s+as\s+([A-Za-z_]\w*))?$/.exec(part);
		if (match === null) {
			continue;
		}
		const imported = match[1] ?? "";
		const local = match[2] ?? imported;
		if (imported.length > 0 && local.length > 0) {
			result.push({ imported, local });
		}
	}
	return result;
}

function parseModule(
	text: string,
	moduleToFile: ReadonlyMap<string, string>,
): PythonModuleInfo {
	const masked = maskPython(text);
	const routers = new Set<string>();
	for (const match of masked.matchAll(ROUTER_ASSIGNMENT)) {
		const name = match[1];
		if (name !== undefined) {
			routers.add(name);
		}
	}

	const imports = new Map<string, PythonImportBinding>();
	for (const match of masked.matchAll(FROM_IMPORT)) {
		const moduleName = match[1] ?? "";
		const names = normalizeImportList(match[2] ?? "");
		for (const { imported, local } of names) {
			const submodule = `${moduleName}.${imported}`;
			const submoduleFile = moduleToFile.get(submodule);
			if (submoduleFile !== undefined) {
				imports.set(local, {
					kind: "module",
					file: submoduleFile,
					symbol: "",
				});
				continue;
			}
			const moduleFile = moduleToFile.get(moduleName);
			if (moduleFile !== undefined) {
				imports.set(local, {
					kind: "symbol",
					file: moduleFile,
					symbol: imported,
				});
			}
		}
	}
	for (const match of masked.matchAll(IMPORT_AS)) {
		const moduleName = match[1] ?? "";
		const alias = match[2] ?? "";
		const moduleFile = moduleToFile.get(moduleName);
		if (moduleFile !== undefined && alias.length > 0) {
			imports.set(alias, { kind: "module", file: moduleFile, symbol: "" });
		}
	}

	const includes: PythonIncludeDirective[] = [];
	for (const match of masked.matchAll(INCLUDE_ROUTER)) {
		const sourceReceiver = (match[1] ?? "").split(".").pop() ?? "";
		const args = match[2] ?? "";
		const comma = args.indexOf(",");
		const firstArg = (comma === -1 ? args : args.slice(0, comma)).trim();
		if (
			sourceReceiver.length === 0 ||
			!/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(firstArg)
		) {
			continue;
		}
		const rest = comma === -1 ? "" : args.slice(comma + 1);
		let prefix = "";
		if (/\bprefix\s*=/.test(rest)) {
			const prefixMatch = /\bprefix\s*=\s*["']([^"']*)["']/.exec(rest);
			if (prefixMatch === null) {
				continue;
			}
			prefix = prefixMatch[1] ?? "";
		}
		includes.push({
			sourceReceiver: match[1] ?? sourceReceiver,
			prefix,
			routerExpr: firstArg,
		});
	}
	return { routers, imports, includes };
}

type ResolvedRouter = { file: string; receiver: string };

function resolveRouterExpression(
	info: PythonModuleInfo,
	file: string,
	expression: string,
): ResolvedRouter | null {
	const parts = expression.split(".");
	const base = parts[0];
	if (base === undefined) {
		return null;
	}
	if (parts.length === 1) {
		const binding = info.imports.get(base);
		if (binding?.kind === "symbol") {
			return { file: binding.file, receiver: binding.symbol };
		}
		if (info.routers.has(base)) {
			return { file, receiver: base };
		}
		return null;
	}
	const attr = parts[parts.length - 1];
	if (attr === undefined) {
		return null;
	}
	const binding = info.imports.get(base);
	if (binding?.kind === "module") {
		return { file: binding.file, receiver: attr };
	}
	if (binding?.kind === "symbol") {
		return { file: binding.file, receiver: attr };
	}
	return null;
}

function resolveSourceReceiver(
	info: PythonModuleInfo,
	file: string,
	expression: string,
): ResolvedRouter {
	const resolved = resolveRouterExpression(info, file, expression);
	if (resolved !== null) {
		return resolved;
	}
	const parts = expression.split(".");
	const last = parts[parts.length - 1] ?? expression;
	return { file, receiver: last };
}

export function buildPythonMountResolver(
	files: ReadonlyMap<string, string>,
	componentDir: string,
): PythonMountResolver {
	const moduleToFile = new Map<string, string>();
	const sortedFiles = [...files.keys()].sort(compareStrings);
	for (const file of sortedFiles) {
		const moduleName = moduleNameFor(componentDir, file);
		if (moduleName === null) {
			continue;
		}
		if (!moduleToFile.has(moduleName)) {
			moduleToFile.set(moduleName, file);
		}
	}
	const infos = new Map<string, PythonModuleInfo>();
	for (const file of sortedFiles) {
		const text = files.get(file);
		if (text === undefined) {
			continue;
		}
		infos.set(file, parseModule(text, moduleToFile));
	}

	const incoming = new Map<string, PythonMountEdge[]>();
	for (const [file, info] of infos) {
		for (const include of info.includes) {
			const target = resolveRouterExpression(info, file, include.routerExpr);
			if (target === null || !infos.has(target.file)) {
				continue;
			}
			const source = resolveSourceReceiver(info, file, include.sourceReceiver);
			const sourceKey = moduleKey(source.file, source.receiver);
			const targetKey = moduleKey(target.file, target.receiver);
			if (sourceKey === targetKey) {
				continue;
			}
			let bucket = incoming.get(targetKey);
			if (bucket === undefined) {
				bucket = [];
				incoming.set(targetKey, bucket);
			}
			bucket.push({ sourceKey, prefix: include.prefix });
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
