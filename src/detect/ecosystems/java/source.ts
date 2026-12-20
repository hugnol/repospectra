/**
 * Lightweight, deterministic Java/Kotlin source scanner.
 *
 * This is intentionally not a compiler: it strips comments while preserving
 * string literals and line numbers, builds a code mask (strings/comments
 * blanked) for brace/class scanning, and extracts annotation ranges with
 * balanced argument parentheses. Patterns are linear and bounded by the file
 * size cap enforced by FileIndex.
 */

export interface AnnotationInfo {
	/** Fully qualified annotation name without the leading `@`. */
	name: string;
	/** Last dotted segment, e.g. `RestController`. */
	simpleName: string;
	/** Raw text inside the annotation parentheses (without the parens). */
	args: string | null;
	start: number;
	end: number;
	line: number;
}

export interface ClassInfo {
	name: string;
	keywordStart: number;
	bodyStart: number;
	bodyEnd: number;
	annotations: AnnotationInfo[];
}

export interface SourceAnalysis {
	text: string;
	/** Comments replaced with spaces; strings kept intact. */
	cleaned: string;
	/** Comments and string/char literal contents blanked; newlines preserved. */
	mask: string;
	lineStarts: number[];
	annotations: AnnotationInfo[];
	classes: ClassInfo[];
	constants: Map<string, string>;
}

function computeLineStarts(text: string): number[] {
	const starts = [0];
	for (let index = 0; index < text.length; index += 1) {
		if (text[index] === "\n") {
			starts.push(index + 1);
		}
	}
	return starts;
}

export function lineAt(lineStarts: readonly number[], index: number): number {
	let low = 0;
	let high = lineStarts.length - 1;
	while (low < high) {
		const mid = Math.floor((low + high + 1) / 2);
		const start = lineStarts[mid] ?? 0;
		if (start <= index) {
			low = mid;
		} else {
			high = mid - 1;
		}
	}
	return low + 1;
}

function blank(character: string | undefined): string {
	return character === "\n" || character === "\r" ? character : " ";
}

function buildCleanedAndMask(text: string): { cleaned: string; mask: string } {
	const cleaned = text.split("");
	const mask = text.split("");
	const length = text.length;

	let index = 0;
	while (index < length) {
		const character = text[index];
		const next = text[index + 1];

		if (character === "/" && next === "/") {
			let end = index;
			while (end < length && text[end] !== "\n") {
				cleaned[end] = " ";
				mask[end] = " ";
				end += 1;
			}
			index = end;
			continue;
		}
		if (character === "/" && next === "*") {
			let end = index;
			while (end < length && !(text[end] === "*" && text[end + 1] === "/")) {
				const replacement = blank(text[end]);
				cleaned[end] = replacement;
				mask[end] = replacement;
				end += 1;
			}
			for (let cursor = end; cursor < Math.min(length, end + 2); cursor += 1) {
				cleaned[cursor] = " ";
				mask[cursor] = " ";
			}
			index = Math.min(length, end + 2);
			continue;
		}

		if (character === '"' && next === '"' && text[index + 2] === '"') {
			// Kotlin/Java text block.
			let end = index + 3;
			while (end < length) {
				if (
					text[end] === '"' &&
					text[end + 1] === '"' &&
					text[end + 2] === '"'
				) {
					end += 3;
					break;
				}
				end += 1;
			}
			for (let cursor = index; cursor < end; cursor += 1) {
				mask[cursor] = blank(text[cursor]);
			}
			index = end;
			continue;
		}

		if (character === '"' || character === "'") {
			const quote = character;
			let end = index + 1;
			while (end < length) {
				const current = text[end] ?? "";
				if (current === "\\") {
					end += 2;
					continue;
				}
				if (current === quote || current === "\n") {
					if (current === quote) {
						end += 1;
					}
					break;
				}
				end += 1;
			}
			end = Math.min(end, length);
			for (let cursor = index; cursor < end; cursor += 1) {
				mask[cursor] = blank(text[cursor]);
			}
			index = end;
			continue;
		}

		index += 1;
	}

	return { cleaned: cleaned.join(""), mask: mask.join("") };
}

function skipQuoted(text: string, start: number): number {
	const quote = text[start];
	if (quote === '"' && text[start + 1] === '"' && text[start + 2] === '"') {
		let index = start + 3;
		while (index < text.length) {
			if (
				text[index] === '"' &&
				text[index + 1] === '"' &&
				text[index + 2] === '"'
			) {
				return index + 3;
			}
			index += 1;
		}
		return text.length;
	}
	let index = start + 1;
	while (index < text.length) {
		const current = text[index];
		if (current === "\\") {
			index += 2;
			continue;
		}
		if (current === quote) {
			return index + 1;
		}
		if (current === "\n") {
			return index;
		}
		index += 1;
	}
	return text.length;
}

function findClosingParen(text: string, openIndex: number): number {
	let depth = 0;
	let index = openIndex;
	while (index < text.length) {
		const character = text[index];
		if (character === '"' || character === "'") {
			index = skipQuoted(text, index);
			continue;
		}
		if (character === "(") {
			depth += 1;
		} else if (character === ")") {
			depth -= 1;
			if (depth === 0) {
				return index;
			}
		}
		index += 1;
	}
	return -1;
}

function isIdentifierStart(character: string | undefined): boolean {
	return character !== undefined && /[A-Za-z_$]/.test(character);
}

function isIdentifierPart(character: string | undefined): boolean {
	return character !== undefined && /[\w$]/.test(character);
}

function scanAnnotations(
	cleaned: string,
	lineStarts: readonly number[],
): AnnotationInfo[] {
	const annotations: AnnotationInfo[] = [];
	const length = cleaned.length;
	let index = 0;

	while (index < length) {
		const character = cleaned[index];
		if (character === '"' || character === "'") {
			index = skipQuoted(cleaned, index);
			continue;
		}
		if (character !== "@" || !isIdentifierStart(cleaned[index + 1])) {
			index += 1;
			continue;
		}
		const start = index;
		let cursor = index + 1;
		let name = "";
		while (cursor < length) {
			const part = cleaned[cursor];
			if (!isIdentifierPart(part)) {
				break;
			}
			name += part;
			cursor += 1;
		}
		// Qualified names: `@org.springframework...Mapping`
		while (cursor < length) {
			let lookahead = cursor;
			while (cleaned[lookahead] === " " || cleaned[lookahead] === "\t") {
				lookahead += 1;
			}
			if (cleaned[lookahead] !== ".") {
				break;
			}
			lookahead += 1;
			while (cleaned[lookahead] === " " || cleaned[lookahead] === "\t") {
				lookahead += 1;
			}
			if (!isIdentifierStart(cleaned[lookahead])) {
				break;
			}
			name += ".";
			cursor = lookahead;
			while (cursor < length && isIdentifierPart(cleaned[cursor])) {
				name += cleaned[cursor];
				cursor += 1;
			}
		}

		let end = cursor;
		let args: string | null = null;
		let paren = cursor;
		while (
			cleaned[paren] === " " ||
			cleaned[paren] === "\t" ||
			cleaned[paren] === "\n" ||
			cleaned[paren] === "\r"
		) {
			paren += 1;
		}
		if (cleaned[paren] === "(") {
			const close = findClosingParen(cleaned, paren);
			if (close !== -1) {
				args = cleaned.slice(paren + 1, close);
				end = close + 1;
			}
		}

		const simpleName = name.slice(name.lastIndexOf(".") + 1);
		annotations.push({
			name,
			simpleName,
			args,
			start,
			end,
			line: lineAt(lineStarts, start),
		});
		index = Math.max(end, index + 1);
	}

	return annotations;
}

function buildBracePairs(mask: string): Map<number, number> {
	const pairs = new Map<number, number>();
	const stack: number[] = [];
	for (let index = 0; index < mask.length; index += 1) {
		const character = mask[index];
		if (character === "{") {
			stack.push(index);
		} else if (character === "}") {
			const open = stack.pop();
			if (open !== undefined) {
				pairs.set(open, index);
			}
		}
	}
	return pairs;
}

function isMaskWhitespace(character: string | undefined): boolean {
	return (
		character === " " ||
		character === "\t" ||
		character === "\n" ||
		character === "\r"
	);
}

function isModifierTokenChar(character: string | undefined): boolean {
	return character !== undefined && /[\w$-]/.test(character);
}

function collectClassAnnotations(
	mask: string,
	keywordStart: number,
	annotationByEnd: ReadonlyMap<number, AnnotationInfo>,
): AnnotationInfo[] {
	const classAnnotations: AnnotationInfo[] = [];
	let boundary = keywordStart;
	while (boundary > 0) {
		let cursor = boundary;
		while (cursor > 0 && isMaskWhitespace(mask[cursor - 1])) {
			cursor -= 1;
		}
		if (cursor === 0) {
			break;
		}
		const annotation = annotationByEnd.get(cursor);
		if (annotation !== undefined) {
			classAnnotations.unshift(annotation);
			boundary = annotation.start;
			continue;
		}
		let tokenStart = cursor;
		while (tokenStart > 0 && isModifierTokenChar(mask[tokenStart - 1])) {
			tokenStart -= 1;
		}
		const first = mask[tokenStart];
		if (
			tokenStart === cursor ||
			first === undefined ||
			!/[A-Za-z_]/.test(first)
		) {
			break;
		}
		boundary = tokenStart;
	}
	return classAnnotations;
}

function findClasses(
	mask: string,
	annotations: readonly AnnotationInfo[],
): ClassInfo[] {
	const classes: ClassInfo[] = [];
	const bracePairs = buildBracePairs(mask);
	const annotationByEnd = new Map<number, AnnotationInfo>();
	for (const annotation of annotations) {
		if (!annotationByEnd.has(annotation.end)) {
			annotationByEnd.set(annotation.end, annotation);
		}
	}
	const matcher = /\bclass\s+([A-Za-z_$][\w$]*)/g;
	for (const match of mask.matchAll(matcher)) {
		const keywordStart = match.index ?? 0;
		const name = match[1];
		if (name === undefined) {
			continue;
		}
		const nameEnd = keywordStart + match[0].length;
		const bodyStart = mask.indexOf("{", nameEnd);
		if (bodyStart === -1) {
			continue;
		}
		const bodyEnd = bracePairs.get(bodyStart) ?? mask.length - 1;

		// Walk backwards over annotations that are separated from the class
		// keyword only by whitespace/modifiers. Annotation arguments can contain
		// `{` (e.g. `@GetMapping({"/a", "/b"})`), so classes are matched by
		// precomputed brace pairs rather than by first/last brace heuristics.
		const classAnnotations = collectClassAnnotations(
			mask,
			keywordStart,
			annotationByEnd,
		);

		classes.push({
			name,
			keywordStart,
			bodyStart,
			bodyEnd,
			annotations: classAnnotations,
		});
	}
	return classes;
}

function decodeStringLiteral(raw: string): string {
	return raw.replace(/\\(.)/g, (_match, escaped: string) => {
		switch (escaped) {
			case "n":
				return "\n";
			case "r":
				return "\r";
			case "t":
				return "\t";
			case "\\":
				return "\\";
			case '"':
				return '"';
			case "'":
				return "'";
			default:
				return escaped;
		}
	});
}

function extractConstants(cleaned: string, mask: string): Map<string, string> {
	const patterns = [
		/\b(?:static\s+final|final\s+static)\s+String\s+([A-Za-z_$][\w$]*)\s*=\s*"((?:[^"\\\n]|\\.)*)"/g,
		/\b(?:const\s+)?val\s+([A-Za-z_$][\w$]*)\s*(?::\s*String\s*)?=\s*"((?:[^"\\\n]|\\.)*)"/g,
	];
	const found = new Map<string, string | null>();
	for (const pattern of patterns) {
		for (const match of cleaned.matchAll(pattern)) {
			const start = match.index ?? 0;
			if (mask[start] === " ") {
				// Match started inside a string literal masked out above.
				continue;
			}
			const name = match[1];
			const raw = match[2];
			if (name === undefined || raw === undefined) {
				continue;
			}
			const value = decodeStringLiteral(raw);
			const existing = found.get(name);
			if (existing === undefined) {
				found.set(name, value);
			} else if (existing !== value) {
				found.set(name, null);
			}
		}
	}
	const constants = new Map<string, string>();
	for (const [name, value] of found) {
		if (value !== null) {
			constants.set(name, value);
		}
	}
	return constants;
}

export function analyzeSource(text: string): SourceAnalysis {
	const { cleaned, mask } = buildCleanedAndMask(text);
	const lineStarts = computeLineStarts(text);
	const annotations = scanAnnotations(cleaned, lineStarts);
	const classes = findClasses(mask, annotations);
	const constants = extractConstants(cleaned, mask);
	return {
		text,
		cleaned,
		mask,
		lineStarts,
		annotations,
		classes,
		constants,
	};
}

/** Split annotation argument text on top-level commas. */
export function splitTopLevel(value: string, separator: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let start = 0;
	let index = 0;
	while (index < value.length) {
		const character = value[index];
		if (character === '"' || character === "'") {
			index = skipQuoted(value, index);
			continue;
		}
		if (character === "(" || character === "[" || character === "{") {
			depth += 1;
		} else if (character === ")" || character === "]" || character === "}") {
			depth = Math.max(0, depth - 1);
		} else if (character === separator && depth === 0) {
			parts.push(value.slice(start, index));
			start = index + 1;
		}
		index += 1;
	}
	parts.push(value.slice(start));
	return parts;
}

export interface ParsedAnnotationArgs {
	named: Map<string, string>;
	positional: string[];
}

export function parseAnnotationArgs(args: string | null): ParsedAnnotationArgs {
	const named = new Map<string, string>();
	const positional: string[] = [];
	if (args === null || args.trim().length === 0) {
		return { named, positional };
	}
	for (const rawPart of splitTopLevel(args, ",")) {
		const part = rawPart.trim();
		if (part.length === 0) {
			continue;
		}
		const match = /^([A-Za-z_$][\w$]*)\s*=\s*([\s\S]+)$/.exec(part);
		if (match !== null) {
			const key = match[1];
			const value = match[2];
			if (key !== undefined && value !== undefined) {
				named.set(key, value.trim());
				continue;
			}
		}
		positional.push(part);
	}
	return { named, positional };
}

export function decodeSourceString(raw: string): string {
	return decodeStringLiteral(raw);
}

export function isStringLiteral(expr: string): boolean {
	const trimmed = expr.trim();
	return (
		trimmed.length >= 2 &&
		trimmed.startsWith('"') &&
		trimmed.endsWith('"') &&
		!trimmed.slice(1, -1).includes('"')
	);
}
