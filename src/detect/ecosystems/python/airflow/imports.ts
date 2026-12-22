import { type PythonToken, parseQualifiedName } from "./syntax.ts";

export interface ImportResolver {
	resolve(name: string): string;
	hasAirflowImport: boolean;
}

function statementEnd(tokens: readonly PythonToken[], start: number): number {
	let depth = 0;
	for (let cursor = start + 1; cursor < tokens.length; cursor += 1) {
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

export function buildImportResolver(
	tokens: readonly PythonToken[],
): ImportResolver {
	const aliases = new Map<string, string>();
	let hasAirflowImport = false;
	const noteModule = (module: string): void => {
		if (module === "airflow" || module.startsWith("airflow.")) {
			hasAirflowImport = true;
		}
	};

	for (let index = 0; index < tokens.length; index += 1) {
		const token = tokens[index];
		if (token === undefined || !token.lineStart) {
			continue;
		}
		if (token.value === "from") {
			const module = parseQualifiedName(tokens, index + 1);
			if (module === null || tokens[module.end]?.value !== "import") {
				continue;
			}
			noteModule(module.name);
			const end = statementEnd(tokens, index);
			let cursor = module.end + 1;
			while (cursor < end) {
				while (
					cursor < end &&
					["(", ")", ","].includes(tokens[cursor]?.value ?? "")
				) {
					cursor += 1;
				}
				const imported = parseQualifiedName(tokens, cursor);
				if (imported === null) {
					cursor += 1;
					continue;
				}
				const original = imported.name.split(".").at(-1) ?? imported.name;
				let local = original;
				cursor = imported.end;
				if (
					tokens[cursor]?.value === "as" &&
					tokens[cursor + 1]?.kind === "identifier"
				) {
					local = tokens[cursor + 1]?.value ?? original;
					cursor += 2;
				}
				aliases.set(local, `${module.name}.${original}`);
			}
			continue;
		}
		if (token.value === "import") {
			const end = statementEnd(tokens, index);
			let cursor = index + 1;
			while (cursor < end) {
				const imported = parseQualifiedName(tokens, cursor);
				if (imported === null) {
					cursor += 1;
					continue;
				}
				noteModule(imported.name);
				cursor = imported.end;
				if (
					tokens[cursor]?.value === "as" &&
					tokens[cursor + 1]?.kind === "identifier"
				) {
					aliases.set(tokens[cursor + 1]?.value ?? "", imported.name);
					cursor += 2;
				} else {
					aliases.set(
						imported.name.split(".")[0] ?? imported.name,
						imported.name.split(".")[0] ?? imported.name,
					);
				}
				if (tokens[cursor]?.value === ",") {
					cursor += 1;
				}
			}
		}
	}

	return {
		hasAirflowImport,
		resolve(name: string): string {
			const exact = aliases.get(name);
			if (exact !== undefined) {
				return exact;
			}
			const [first, ...rest] = name.split(".");
			const prefix = first === undefined ? undefined : aliases.get(first);
			return prefix === undefined ? name : [prefix, ...rest].join(".");
		},
	};
}
