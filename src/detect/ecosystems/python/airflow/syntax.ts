import { maskPython } from "../routes.ts";

export type PythonTokenKind = "identifier" | "string" | "number" | "symbol";

export interface PythonToken {
	kind: PythonTokenKind;
	value: string;
	dynamic: boolean;
	start: number;
	line: number;
	column: number;
	lineStart: boolean;
	pair: number | null;
}

export interface Segment {
	start: number;
	end: number;
}

export interface QualifiedName {
	name: string;
	end: number;
}

export interface CallInfo extends QualifiedName {
	start: number;
	open: number;
	close: number;
	args: Segment[];
}

const OPENERS = new Set(["(", "[", "{"]);
const CLOSERS = new Set([")", "]", "}"]);
const STRING_PREFIXES = new Set([
	"",
	"r",
	"u",
	"b",
	"f",
	"fr",
	"rf",
	"br",
	"rb",
]);

function isIdentifierStart(character: string): boolean {
	return /[A-Za-z_]/.test(character);
}

function isIdentifierPart(character: string): boolean {
	return /[A-Za-z0-9_]/.test(character);
}

function decodeStringBody(body: string): string {
	let result = "";
	for (let index = 0; index < body.length; index += 1) {
		const character = body[index] ?? "";
		if (character !== "\\") {
			result += character;
			continue;
		}
		const escaped = body[index + 1];
		if (escaped === undefined) {
			result += "\\";
			continue;
		}
		index += 1;
		const simple: Record<string, string> = {
			n: "\n",
			r: "\r",
			t: "\t",
			"\\": "\\",
			"'": "'",
			'"': '"',
		};
		result += simple[escaped] ?? escaped;
	}
	return result;
}

/** Tokenize Python source without evaluating it. Comments/docstrings are masked. */
export function tokenizePython(text: string): PythonToken[] {
	const masked = maskPython(text);
	const tokens: PythonToken[] = [];
	const stack: number[] = [];
	let index = 0;
	let line = 1;
	let column = 0;
	let lineStart = true;

	const advance = (): string => {
		const character = masked[index] ?? "";
		index += 1;
		if (character === "\n") {
			line += 1;
			column = 0;
			lineStart = true;
		} else {
			column += 1;
		}
		return character;
	};
	const push = (
		kind: PythonTokenKind,
		value: string,
		start: number,
		tokenLine: number,
		tokenColumn: number,
		tokenLineStart: boolean,
		dynamic = false,
	): void => {
		tokens.push({
			kind,
			value,
			dynamic,
			start,
			line: tokenLine,
			column: tokenColumn,
			lineStart: tokenLineStart,
			pair: null,
		});
	};

	while (index < masked.length) {
		const character = masked[index] ?? "";
		if (/\s/.test(character)) {
			advance();
			continue;
		}
		if (character === "\\" && masked[index + 1] === "\n") {
			advance();
			advance();
			continue;
		}

		const start = index;
		const tokenLine = line;
		const tokenColumn = column;
		const tokenLineStart = lineStart;
		const stringStart = /^([A-Za-z]{0,3})("""|'''|"|')/.exec(
			masked.slice(index),
		);
		const prefix = stringStart?.[1]?.toLowerCase();
		const quote = stringStart?.[2];
		if (
			stringStart !== null &&
			prefix !== undefined &&
			quote !== undefined &&
			STRING_PREFIXES.has(prefix)
		) {
			for (let count = 0; count < prefix.length + quote.length; count += 1) {
				advance();
			}
			const bodyStart = index;
			let body = "";
			let closed = false;
			while (index < masked.length) {
				if (masked.startsWith(quote, index)) {
					body = masked.slice(bodyStart, index);
					for (let count = 0; count < quote.length; count += 1) {
						advance();
					}
					closed = true;
					break;
				}
				const current = advance();
				if (current === "\\" && quote.length === 1 && index < masked.length) {
					advance();
				}
			}
			if (!closed) {
				body = masked.slice(bodyStart);
			}
			push(
				"string",
				decodeStringBody(body),
				start,
				tokenLine,
				tokenColumn,
				tokenLineStart,
				quote.length === 3 || prefix.includes("f") || prefix.includes("b"),
			);
			lineStart = false;
			continue;
		}

		if (isIdentifierStart(character)) {
			let value = advance();
			while (isIdentifierPart(masked[index] ?? "")) {
				value += advance();
			}
			push("identifier", value, start, tokenLine, tokenColumn, tokenLineStart);
			lineStart = false;
			continue;
		}
		if (/[0-9]/.test(character)) {
			let value = advance();
			while (/[A-Za-z0-9_.]/.test(masked[index] ?? "")) {
				value += advance();
			}
			push("number", value, start, tokenLine, tokenColumn, tokenLineStart);
			lineStart = false;
			continue;
		}

		const two = masked.slice(index, index + 2);
		const symbol = [
			"<<",
			">>",
			"==",
			"!=",
			"<=",
			">=",
			":=",
			"->",
			"**",
		].includes(two)
			? two
			: character;
		advance();
		if (symbol.length === 2) {
			advance();
		}
		push("symbol", symbol, start, tokenLine, tokenColumn, tokenLineStart);
		if (OPENERS.has(symbol)) {
			stack.push(tokens.length - 1);
		} else if (CLOSERS.has(symbol)) {
			const opener = stack.pop();
			const openerToken = opener === undefined ? undefined : tokens[opener];
			const closerToken = tokens[tokens.length - 1];
			if (
				opener !== undefined &&
				openerToken !== undefined &&
				closerToken !== undefined
			) {
				openerToken.pair = tokens.length - 1;
				closerToken.pair = opener;
			}
		}
		lineStart = false;
	}
	return tokens;
}

export function parseQualifiedName(
	tokens: readonly PythonToken[],
	start: number,
): QualifiedName | null {
	if (tokens[start]?.kind !== "identifier") {
		return null;
	}
	const parts = [tokens[start].value];
	let end = start + 1;
	while (tokens[end]?.value === "." && tokens[end + 1]?.kind === "identifier") {
		const part = tokens[end + 1]?.value;
		if (part === undefined) {
			break;
		}
		parts.push(part);
		end += 2;
	}
	return { name: parts.join("."), end };
}

export function splitSegments(
	tokens: readonly PythonToken[],
	start: number,
	end: number,
): Segment[] {
	const result: Segment[] = [];
	let segmentStart = start;
	let cursor = start;
	while (cursor < end) {
		const token = tokens[cursor];
		if (token === undefined) {
			break;
		}
		if (OPENERS.has(token.value) && token.pair !== null && token.pair < end) {
			cursor = token.pair + 1;
			continue;
		}
		if (token.value === ",") {
			if (segmentStart < cursor) {
				result.push({ start: segmentStart, end: cursor });
			}
			segmentStart = cursor + 1;
		}
		cursor += 1;
	}
	if (segmentStart < end) {
		result.push({ start: segmentStart, end });
	}
	return result;
}

export function parseCall(
	tokens: readonly PythonToken[],
	start: number,
): CallInfo | null {
	const qualified = parseQualifiedName(tokens, start);
	if (qualified === null) {
		return null;
	}
	const open = qualified.end;
	const close = tokens[open]?.value === "(" ? tokens[open].pair : null;
	if (close === null || close === undefined) {
		return null;
	}
	return {
		...qualified,
		start,
		open,
		close,
		args: splitSegments(tokens, open + 1, close),
	};
}

export function keywordArgument(
	tokens: readonly PythonToken[],
	call: CallInfo,
	name: string,
): Segment | null {
	for (const argument of call.args) {
		if (
			tokens[argument.start]?.kind === "identifier" &&
			tokens[argument.start]?.value === name &&
			tokens[argument.start + 1]?.value === "=" &&
			argument.start + 2 < argument.end
		) {
			return { start: argument.start + 2, end: argument.end };
		}
	}
	return null;
}

export function positionalArguments(
	tokens: readonly PythonToken[],
	call: CallInfo,
): Segment[] {
	return call.args.filter(
		(argument) =>
			!(
				tokens[argument.start]?.kind === "identifier" &&
				tokens[argument.start + 1]?.value === "="
			),
	);
}

export function listItems(
	tokens: readonly PythonToken[],
	segment: Segment,
): Segment[] | null {
	const open = tokens[segment.start];
	if (
		open === undefined ||
		!(["[", "("] as string[]).includes(open.value) ||
		open.pair !== segment.end - 1
	) {
		return null;
	}
	return splitSegments(tokens, segment.start + 1, segment.end - 1);
}

export function findHeaderColon(
	tokens: readonly PythonToken[],
	start: number,
): number | null {
	for (let cursor = start; cursor < tokens.length; cursor += 1) {
		const token = tokens[cursor];
		if (token === undefined) {
			break;
		}
		if (OPENERS.has(token.value) && token.pair !== null) {
			cursor = token.pair;
			continue;
		}
		if (token.value === ":") {
			return cursor;
		}
		if (token.value === ";" || (token.lineStart && cursor > start)) {
			break;
		}
	}
	return null;
}

export function findBlockEnd(
	tokens: readonly PythonToken[],
	colonIndex: number,
	indent: number,
): number {
	let depth = 0;
	for (let cursor = colonIndex + 1; cursor < tokens.length; cursor += 1) {
		const token = tokens[cursor];
		if (token === undefined) {
			break;
		}
		if (
			depth === 0 &&
			token.lineStart &&
			token.line > (tokens[colonIndex]?.line ?? 0) &&
			token.column <= indent
		) {
			return cursor;
		}
		if (OPENERS.has(token.value)) {
			depth += 1;
		} else if (CLOSERS.has(token.value) && depth > 0) {
			depth -= 1;
		}
	}
	return tokens.length;
}

export function sourceFor(relativePath: string, token: PythonToken): string {
	return `${relativePath}:${token.line}`;
}
