import type { ImportResolver } from "./imports.ts";
import {
	type CallInfo,
	keywordArgument,
	listItems,
	type PythonToken,
	parseCall,
	positionalArguments,
	type Segment,
	sourceFor,
} from "./syntax.ts";

export interface StaticAsset {
	name: string | null;
	uri: string | null;
	group: string | null;
	source: string;
}

type Redactor = (value: string) => string;

function expressionEnd(tokens: readonly PythonToken[], start: number): number {
	let depth = 0;
	for (let cursor = start; cursor < tokens.length; cursor += 1) {
		const token = tokens[cursor];
		if (token === undefined) {
			break;
		}
		if (
			depth === 0 &&
			((token.lineStart && token.line > (tokens[start]?.line ?? 0)) ||
				token.value === ";")
		) {
			return cursor;
		}
		if (["(", "[", "{"].includes(token.value)) {
			depth += 1;
		} else if ([")", "]", "}"].includes(token.value) && depth > 0) {
			depth -= 1;
		}
	}
	return tokens.length;
}

function collectConstants(
	tokens: readonly PythonToken[],
): Map<string, Segment> {
	const constants = new Map<string, Segment>();
	for (let index = 0; index + 2 < tokens.length; index += 1) {
		const token = tokens[index];
		if (
			token?.kind !== "identifier" ||
			!token.lineStart ||
			tokens[index + 1]?.value !== "="
		) {
			continue;
		}
		if (!constants.has(token.value)) {
			constants.set(token.value, {
				start: index + 2,
				end: expressionEnd(tokens, index + 2),
			});
		}
	}
	return constants;
}

function parenthesized(
	tokens: readonly PythonToken[],
	segment: Segment,
): Segment {
	const open = tokens[segment.start];
	return open?.value === "(" && open.pair === segment.end - 1
		? { start: segment.start + 1, end: segment.end - 1 }
		: segment;
}

/** Resolve only literal/same-file-constant strings. Undefined means dynamic. */
export function staticString(
	tokens: readonly PythonToken[],
	constants: ReadonlyMap<string, Segment>,
	segment: Segment,
	seen = new Set<string>(),
): string | null | undefined {
	const inner = parenthesized(tokens, segment);
	if (inner.end !== inner.start + 1) {
		return undefined;
	}
	const token = tokens[inner.start];
	if (token?.kind === "string") {
		return token.dynamic ? undefined : token.value;
	}
	if (token?.kind === "identifier") {
		if (token.value === "None") {
			return null;
		}
		if (seen.has(token.value)) {
			return undefined;
		}
		const constant = constants.get(token.value);
		if (constant === undefined) {
			return undefined;
		}
		const nextSeen = new Set(seen);
		nextSeen.add(token.value);
		return staticString(tokens, constants, constant, nextSeen);
	}
	return undefined;
}

export function sanitizeAssetUri(uri: string, redact: Redactor): string {
	let sanitized = uri.trim();
	const authority = /^([A-Za-z][A-Za-z0-9+.-]{0,31}:\/\/|\/\/)([^/?#]*)/.exec(
		sanitized,
	);
	if (authority !== null) {
		const prefix = authority[1] ?? "";
		const domain = authority[2] ?? "";
		const at = domain.lastIndexOf("@");
		if (at !== -1) {
			sanitized = `${prefix}${domain.slice(at + 1)}${sanitized.slice((authority[0] ?? "").length)}`;
		}
	}
	const query = sanitized.indexOf("?");
	const fragment = sanitized.indexOf("#");
	const endings = [query, fragment].filter((index) => index !== -1);
	if (endings.length > 0) {
		sanitized = sanitized.slice(0, Math.min(...endings));
	}
	return redact(sanitized);
}

function isAssetConstructor(name: string): boolean {
	return ["Asset", "Dataset", "AssetAlias", "DatasetAlias", "asset"].includes(
		name,
	);
}

export class AssetResolver {
	readonly constants: ReadonlyMap<string, Segment>;
	private readonly functions = new Map<string, StaticAsset>();
	private readonly relativePath: string;
	private readonly tokens: readonly PythonToken[];
	private readonly imports: ImportResolver;
	private readonly redact: Redactor;

	constructor(
		relativePath: string,
		tokens: readonly PythonToken[],
		imports: ImportResolver,
		redact: Redactor,
	) {
		this.relativePath = relativePath;
		this.tokens = tokens;
		this.imports = imports;
		this.redact = redact;
		this.constants = collectConstants(tokens);
	}

	registerFunction(name: string, asset: StaticAsset): void {
		this.functions.set(name, asset);
	}

	string(segment: Segment): string | null | undefined {
		return staticString(this.tokens, this.constants, segment);
	}

	private isResolvedAssetConstructor(callName: string): boolean {
		const resolved = this.imports.resolve(callName);
		const final = resolved.split(".").at(-1) ?? "";
		if (!isAssetConstructor(final)) {
			return false;
		}
		return (
			resolved.startsWith("airflow.") ||
			(resolved === callName && this.imports.hasAirflowImport)
		);
	}

	fromCall(
		call: CallInfo,
		fallbackName: string | null = null,
	): StaticAsset | null {
		if (!this.isResolvedAssetConstructor(call.name)) {
			return null;
		}
		const constructorName =
			this.imports.resolve(call.name).split(".").at(-1) ?? "";
		let name: string | null = fallbackName;
		let uri: string | null = null;
		let group: string | null = null;
		let invalid = false;
		const readKeyword = (keyword: string): string | null | undefined => {
			const segment = keywordArgument(this.tokens, call, keyword);
			return segment === null ? undefined : this.string(segment);
		};
		const nameArgument = keywordArgument(this.tokens, call, "name");
		const uriArgument = keywordArgument(this.tokens, call, "uri");
		const groupArgument = keywordArgument(this.tokens, call, "group");
		if (nameArgument !== null) {
			const value = readKeyword("name");
			if (value === undefined) {
				invalid = true;
			} else {
				name = value;
			}
		}
		if (uriArgument !== null) {
			const value = readKeyword("uri");
			if (value === undefined) {
				invalid = true;
			} else {
				uri = value;
			}
		}
		if (groupArgument !== null) {
			const value = readKeyword("group");
			if (value === undefined) {
				invalid = true;
			} else {
				group = value;
			}
		}

		const positional = positionalArguments(this.tokens, call);
		if (positional.length > 0) {
			const firstSegment = positional[0];
			const first =
				firstSegment === undefined ? undefined : this.string(firstSegment);
			if (first === undefined || first === null || positional.length > 1) {
				invalid = true;
			} else if (constructorName === "Dataset") {
				uri = first;
			} else if (
				constructorName === "AssetAlias" ||
				constructorName === "DatasetAlias"
			) {
				name = first;
			} else if (first.includes("://") || first.startsWith("/")) {
				uri = first;
			} else {
				name = first;
			}
		}
		if (invalid) {
			return null;
		}
		for (const value of [name, uri, group]) {
			if (typeof value === "string" && /{{|{%/.test(value)) {
				return null;
			}
		}
		const sourceToken = this.tokens[call.start];
		if (sourceToken === undefined) {
			return null;
		}
		return {
			name: name === null ? null : this.redact(name),
			uri: uri === null ? null : sanitizeAssetUri(uri, this.redact),
			group: group === null ? null : this.redact(group),
			source: sourceFor(this.relativePath, sourceToken),
		};
	}

	resolve(segment: Segment, seen = new Set<string>()): StaticAsset | null {
		const inner = parenthesized(this.tokens, segment);
		const call = parseCall(this.tokens, inner.start);
		if (call !== null && call.close === inner.end - 1) {
			return this.fromCall(call);
		}
		if (inner.end !== inner.start + 1) {
			return null;
		}
		const identifier = this.tokens[inner.start];
		if (identifier?.kind !== "identifier" || seen.has(identifier.value)) {
			return null;
		}
		const registered = this.functions.get(identifier.value);
		if (registered !== undefined) {
			return registered;
		}
		const constant = this.constants.get(identifier.value);
		if (constant === undefined) {
			return null;
		}
		const nextSeen = new Set(seen);
		nextSeen.add(identifier.value);
		return this.resolve(constant, nextSeen);
	}

	resolveMany(segment: Segment, seen = new Set<string>()): StaticAsset[] {
		const items = listItems(this.tokens, segment);
		if (items !== null) {
			return items
				.map((item) => this.resolve(item))
				.filter((asset): asset is StaticAsset => asset !== null);
		}
		if (segment.end === segment.start + 1) {
			const identifier = this.tokens[segment.start];
			if (identifier?.kind === "identifier" && !seen.has(identifier.value)) {
				const constant = this.constants.get(identifier.value);
				if (constant !== undefined) {
					const nextSeen = new Set(seen);
					nextSeen.add(identifier.value);
					return this.resolveMany(constant, nextSeen);
				}
			}
		}
		const asset = this.resolve(segment);
		return asset === null ? [] : [asset];
	}
}
