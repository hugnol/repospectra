import type { EnvVar, Route, Table } from "../../../manifest/schema.ts";
import { isSensitiveName } from "../../../util/redact.ts";
import { extractRoutes } from "./routes.ts";
import {
	type AnnotationInfo,
	decodeSourceString,
	isStringLiteral,
	lineAt,
	parseAnnotationArgs,
	type SourceAnalysis,
} from "./source.ts";

/**
 * Spring source scanning: entrypoints, controller routes, heuristic env names,
 * JPA entity tables and configuration-property prefixes. Findings are
 * deterministic and never include expression values beyond static route path
 * literals and table names.
 */

export interface SpringSourceScan {
	entrypoint: string | null;
	routes: Route[];
	env: EnvVar[];
	entityTables: Table[];
}

export function canonicalEnvName(raw: string): string | null {
	const trimmed = raw.trim();
	if (trimmed.length === 0 || !/^[A-Za-z_][\w.-]*$/.test(trimmed)) {
		return null;
	}
	const canonical = trimmed
		.replace(/[.-]+/g, "_")
		.replace(/[^A-Za-z0-9_]/g, "_")
		.replace(/_+/g, "_")
		.replace(/^_+|_+$/g, "")
		.toUpperCase();
	return canonical.length > 0 ? canonical : null;
}

export function toSnakeCase(name: string): string {
	return name
		.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
		.replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
		.toLowerCase();
}

function stringLiteralValue(expression: string | null): string | null {
	if (expression === null) {
		return null;
	}
	const trimmed = expression.trim();
	if (!isStringLiteral(trimmed)) {
		return null;
	}
	return decodeSourceString(trimmed.slice(1, -1));
}

function valuePlaceholderKeys(annotation: AnnotationInfo): string[] {
	if (annotation.args === null) {
		return [];
	}
	const keys: string[] = [];
	for (const match of annotation.args.matchAll(/\\?\$\{([^{}]+)\}/g)) {
		const body = match[1];
		if (body === undefined) {
			continue;
		}
		const colon = body.indexOf(":");
		const key = (colon === -1 ? body : body.slice(0, colon)).trim();
		if (key.length > 0) {
			keys.push(key);
		}
	}
	return keys;
}

function configurationPropertiesPrefix(
	annotation: AnnotationInfo,
): string | null {
	if (annotation.args === null) {
		return null;
	}
	const parsed = parseAnnotationArgs(annotation.args);
	const raw =
		parsed.named.get("prefix") ??
		parsed.named.get("value") ??
		parsed.positional[0] ??
		null;
	return stringLiteralValue(raw);
}

function entityTableName(
	classAnnotations: readonly AnnotationInfo[],
	className: string,
): string {
	for (const annotation of classAnnotations) {
		if (annotation.simpleName !== "Table") {
			continue;
		}
		const parsed =
			annotation.args === null
				? { named: new Map<string, string>(), positional: [] }
				: parseAnnotationArgs(annotation.args);
		const expression = parsed.named.get("name") ?? parsed.positional[0] ?? null;
		const value = stringLiteralValue(expression);
		if (value !== null && value.trim().length > 0) {
			return value.trim();
		}
	}
	return toSnakeCase(className);
}

function hasMainMethod(
	analysis: SourceAnalysis,
	relativePath: string,
): boolean {
	const javaMain =
		/\b(?:public\s+static|static\s+public)\s+void\s+main\s*\(/.test(
			analysis.mask,
		);
	if (javaMain) {
		return true;
	}
	if (relativePath.toLowerCase().endsWith(".kt")) {
		return /\bfun\s+main\s*\(/.test(analysis.mask);
	}
	return false;
}

export function scanSpringSource(
	relativePath: string,
	analysis: SourceAnalysis,
	options: { routes?: boolean; config?: boolean; routeLimit?: number } = {},
): SpringSourceScan {
	const routes =
		options.routes === false
			? []
			: extractRoutes(analysis, relativePath, options.routeLimit ?? 200);
	const env: EnvVar[] = [];
	const seenEnv = new Set<string>();
	const envEnabled = options.config !== false;
	const addEnv = (name: string | null, source: string) => {
		if (!envEnabled || name === null) {
			return;
		}
		const key = `${name}\u0000${source}`;
		if (seenEnv.has(key)) {
			return;
		}
		seenEnv.add(key);
		env.push({
			name,
			source,
			sensitive: isSensitiveName(name),
			basis: "heuristic",
			confidence: "medium",
		});
	};

	for (const annotation of envEnabled ? analysis.annotations : []) {
		const source = `${relativePath}:${annotation.line}`;
		if (annotation.simpleName === "Value") {
			for (const key of valuePlaceholderKeys(annotation)) {
				addEnv(canonicalEnvName(key), source);
			}
		} else if (annotation.simpleName === "ConfigurationProperties") {
			const prefix = configurationPropertiesPrefix(annotation);
			if (prefix !== null) {
				addEnv(canonicalEnvName(prefix), source);
			}
		}
	}

	for (const match of (envEnabled ? analysis.cleaned : "").matchAll(
		/\bSystem\s*\.\s*getenv\s*\(\s*"((?:[^"\\\n]|\\.)*)"\s*\)/g,
	)) {
		const raw = match[1];
		const index = match.index ?? 0;
		if (raw === undefined) {
			continue;
		}
		const name = canonicalEnvName(decodeSourceString(raw));
		const line = lineAt(analysis.lineStarts, index);
		addEnv(name, `${relativePath}:${line}`);
	}

	const entityTables: Table[] = [];
	for (const classInfo of analysis.classes) {
		const entityAnnotation = classInfo.annotations.find(
			(annotation) => annotation.simpleName === "Entity",
		);
		if (entityAnnotation === undefined) {
			continue;
		}
		entityTables.push({
			name: entityTableName(classInfo.annotations, classInfo.name),
			source: relativePath,
			basis: "heuristic",
		});
	}

	let entrypoint: string | null = null;
	const hasBootApplication = analysis.annotations.some(
		(annotation) => annotation.simpleName === "SpringBootApplication",
	);
	if (hasBootApplication || hasMainMethod(analysis, relativePath)) {
		entrypoint = relativePath;
	}

	return { entrypoint, routes, env, entityTables };
}
