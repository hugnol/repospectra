import type { Basis, Confidence, Route } from "../../../manifest/schema.ts";
import {
	type AnnotationInfo,
	decodeSourceString,
	isStringLiteral,
	parseAnnotationArgs,
	type SourceAnalysis,
	splitTopLevel,
} from "./source.ts";

/**
 * Spring controller route extraction.
 *
 * Static string literals produce `high` confidence; same-file constants or
 * unresolved dynamic expressions produce `low` confidence (dynamic paths fall
 * back to a deterministic `:dynamic` placeholder). Findings are heuristic
 * because they come from a lightweight source scan, not a compiler.
 */

const MAPPING_METHODS: Record<string, string> = {
	GetMapping: "GET",
	PostMapping: "POST",
	PutMapping: "PUT",
	DeleteMapping: "DELETE",
	PatchMapping: "PATCH",
};

const MAPPING_ANNOTATIONS = new Set([
	"RequestMapping",
	"GetMapping",
	"PostMapping",
	"PutMapping",
	"DeleteMapping",
	"PatchMapping",
]);

const CONTROLLER_ANNOTATIONS = new Set(["RestController", "Controller"]);

const DYNAMIC_SEGMENT = ":dynamic";

interface ExpressionResult {
	values: string[];
	usedConstant: boolean;
	resolved: boolean;
}

function stripOuterParens(expression: string): string {
	let trimmed = expression.trim();
	while (trimmed.startsWith("(") && trimmed.endsWith(")")) {
		// Only strip when the outer parens are balanced as a single group.
		let depth = 0;
		let balanced = true;
		for (let index = 0; index < trimmed.length - 1; index += 1) {
			const character = trimmed[index];
			if (character === "(") {
				depth += 1;
			} else if (character === ")") {
				depth -= 1;
				if (depth === 0) {
					balanced = false;
					break;
				}
			}
		}
		if (!balanced) {
			break;
		}
		trimmed = trimmed.slice(1, -1).trim();
	}
	return trimmed;
}

function splitConcatenation(expression: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let start = 0;
	let index = 0;
	while (index < expression.length) {
		const character = expression[index];
		if (character === '"' || character === "'") {
			const quote = character;
			index += 1;
			while (index < expression.length) {
				const current = expression[index];
				if (current === "\\") {
					index += 2;
					continue;
				}
				if (current === quote) {
					index += 1;
					break;
				}
				index += 1;
			}
			continue;
		}
		if (character === "(" || character === "[" || character === "{") {
			depth += 1;
		} else if (character === ")" || character === "]" || character === "}") {
			depth = Math.max(0, depth - 1);
		} else if (character === "+" && depth === 0) {
			parts.push(expression.slice(start, index));
			start = index + 1;
		}
		index += 1;
	}
	parts.push(expression.slice(start));
	return parts;
}

function resolveIdentifier(
	identifier: string,
	constants: ReadonlyMap<string, string>,
): string | null {
	const trimmed = identifier.trim();
	const direct = constants.get(trimmed);
	if (direct !== undefined) {
		return direct;
	}
	const lastDot = trimmed.lastIndexOf(".");
	if (lastDot !== -1) {
		const suffix = constants.get(trimmed.slice(lastDot + 1));
		if (suffix !== undefined) {
			return suffix;
		}
	}
	return null;
}

function evaluateSingle(
	rawExpression: string,
	constants: ReadonlyMap<string, string>,
): ExpressionResult {
	const expression = stripOuterParens(rawExpression);
	if (isStringLiteral(expression)) {
		return {
			values: [decodeSourceString(expression.slice(1, -1))],
			usedConstant: false,
			resolved: true,
		};
	}
	const parts = splitConcatenation(expression);
	let value = "";
	let usedConstant = false;
	for (const part of parts) {
		const piece = stripOuterParens(part);
		if (isStringLiteral(piece)) {
			value += decodeSourceString(piece.slice(1, -1));
			continue;
		}
		if (/^[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*$/.test(piece)) {
			const resolved = resolveIdentifier(piece, constants);
			if (resolved !== null) {
				value += resolved;
				usedConstant = true;
				continue;
			}
		}
		return { values: [], usedConstant: false, resolved: false };
	}
	return { values: [value], usedConstant, resolved: true };
}

function evaluateExpression(
	rawExpression: string,
	constants: ReadonlyMap<string, string>,
): ExpressionResult {
	const trimmed = stripOuterParens(rawExpression);
	if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
		const inner = trimmed.slice(1, -1).trim();
		if (inner.length === 0) {
			return { values: [""], usedConstant: false, resolved: true };
		}
		const values: string[] = [];
		let usedConstant = false;
		for (const part of splitTopLevel(inner, ",")) {
			if (part.trim().length === 0) {
				continue;
			}
			const result = evaluateExpression(part, constants);
			if (!result.resolved) {
				return { values: [], usedConstant: false, resolved: false };
			}
			values.push(...result.values);
			usedConstant = usedConstant || result.usedConstant;
		}
		if (values.length === 0) {
			return { values: [""], usedConstant: false, resolved: true };
		}
		return { values, usedConstant, resolved: true };
	}
	return evaluateSingle(trimmed, constants);
}

function mappingArgExpression(
	annotation: AnnotationInfo,
	names: readonly string[],
): string | null {
	if (annotation.args === null) {
		return null;
	}
	const parsed = parseAnnotationArgs(annotation.args);
	for (const name of names) {
		const value = parsed.named.get(name);
		if (value !== undefined) {
			return value;
		}
	}
	return parsed.positional[0] ?? null;
}

function extractPaths(
	annotation: AnnotationInfo,
	constants: ReadonlyMap<string, string>,
): ExpressionResult {
	const expression = mappingArgExpression(annotation, ["value", "path"]);
	if (expression === null) {
		return { values: [""], usedConstant: false, resolved: true };
	}
	return evaluateExpression(expression, constants);
}

function extractHttpMethods(annotation: AnnotationInfo): string[] {
	const fixed = MAPPING_METHODS[annotation.simpleName];
	if (fixed !== undefined) {
		return [fixed];
	}
	if (annotation.simpleName !== "RequestMapping" || annotation.args === null) {
		return ["ANY"];
	}
	const parsed = parseAnnotationArgs(annotation.args);
	const methodExpression = parsed.named.get("method");
	if (methodExpression === undefined) {
		return ["ANY"];
	}
	const methods: string[] = [];
	for (const match of methodExpression.matchAll(
		/(?:RequestMethod\s*\.\s*)?([A-Z]+)\b/g,
	)) {
		const method = match[1];
		if (method === undefined) {
			continue;
		}
		if (
			[
				"GET",
				"POST",
				"PUT",
				"DELETE",
				"PATCH",
				"HEAD",
				"OPTIONS",
				"TRACE",
			].includes(method) &&
			!methods.includes(method)
		) {
			methods.push(method);
		}
	}
	return methods.length > 0 ? methods : ["ANY"];
}

function joinRoutePath(classPath: string, methodPath: string): string {
	const classSegments = classPath
		.split("/")
		.map((segment) => segment.trim())
		.filter((segment) => segment.length > 0);
	const methodSegments = methodPath
		.split("/")
		.map((segment) => segment.trim())
		.filter((segment) => segment.length > 0);
	const segments = [...classSegments, ...methodSegments];
	return segments.length === 0 ? "/" : `/${segments.join("/")}`;
}

function isMappingAnnotation(annotation: AnnotationInfo): boolean {
	return MAPPING_ANNOTATIONS.has(annotation.simpleName);
}

export function extractRoutes(
	analysis: SourceAnalysis,
	sourcePath: string,
	limit = 200,
): Route[] {
	const routes: Route[] = [];
	const seen = new Set<string>();
	const constants = analysis.constants;

	for (const classInfo of analysis.classes) {
		const isController = classInfo.annotations.some((annotation) =>
			CONTROLLER_ANNOTATIONS.has(annotation.simpleName),
		);
		if (!isController) {
			continue;
		}

		const classMappings = classInfo.annotations.filter(isMappingAnnotation);
		const classPathSpecs: Array<{
			path: string;
			usedConstant: boolean;
			resolved: boolean;
		}> = [];
		if (classMappings.length === 0) {
			classPathSpecs.push({ path: "", usedConstant: false, resolved: true });
		} else {
			for (const annotation of classMappings) {
				const result = extractPaths(annotation, constants);
				if (!result.resolved) {
					classPathSpecs.push({
						path: DYNAMIC_SEGMENT,
						usedConstant: false,
						resolved: false,
					});
				} else {
					for (const path of result.values) {
						classPathSpecs.push({
							path,
							usedConstant: result.usedConstant,
							resolved: true,
						});
					}
				}
			}
		}

		const methodMappings = analysis.annotations.filter(
			(annotation) =>
				isMappingAnnotation(annotation) &&
				annotation.start > classInfo.bodyStart &&
				annotation.start <= classInfo.bodyEnd,
		);

		for (const annotation of methodMappings) {
			if (routes.length >= limit) {
				return routes;
			}
			const pathResult = extractPaths(annotation, constants);
			const methods = extractHttpMethods(annotation);
			const line = annotation.line;
			const methodSpecs = pathResult.resolved
				? pathResult.values.map((path) => ({
						path,
						usedConstant: pathResult.usedConstant,
					}))
				: [{ path: DYNAMIC_SEGMENT, usedConstant: false }];

			for (const classSpec of classPathSpecs) {
				for (const methodSpec of methodSpecs) {
					for (const method of methods) {
						const routePath = joinRoutePath(classSpec.path, methodSpec.path);
						const confidence: Confidence =
							classSpec.resolved &&
							classSpec.usedConstant === false &&
							pathResult.resolved &&
							methodSpec.usedConstant === false
								? "high"
								: "low";
						const basis: Basis = "heuristic";
						const source = `${sourcePath}:${line}`;
						const key = `${method}\u0000${routePath}\u0000${source}`;
						if (seen.has(key)) {
							continue;
						}
						seen.add(key);
						routes.push({
							method,
							path: routePath,
							source,
							framework: "spring",
							confidence,
							basis,
						});
						if (routes.length >= limit) {
							return routes;
						}
					}
				}
			}
		}
	}

	return routes;
}
