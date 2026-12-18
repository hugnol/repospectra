import path from "node:path";
import { parseAllDocuments } from "yaml";
import type { EnvVar } from "../../../manifest/schema.ts";
import { isSensitiveName } from "../../../util/redact.ts";
import { collectYamlKeys } from "../../../util/yaml.ts";
import type { DetectorContext } from "../../registry.ts";
import { isRecord, readOptionalText, uniqueSorted } from "./common.ts";

/**
 * Spring configuration file scanning (`application*`, `bootstrap*` as
 * `.properties`, `.yml`, `.yaml`). Only key names, profile names from filenames,
 * and the `server.servlet.context-path` value (redacted) are emitted. Other
 * values never leave this module.
 */

export interface ParsedConfigFile {
	profile: string | null;
	keys: string[];
	basePath: string | null;
	env: EnvVar[];
}

const PLACEHOLDER_ENV = /\$\{([A-Z][A-Z0-9_]*)(?::[^}]*)?\}/g;

/**
 * Extract uppercase `${ENV_NAME}` placeholders from Spring config values.
 * Only the variable name and line are recorded; config values are discarded.
 * Uppercase-only matching avoids treating property references such as
 * `${app.greeting}` as environment variables.
 */
function extractPlaceholderEnvs(relativePath: string, text: string): EnvVar[] {
	const firstLineByName = new Map<string, number>();
	const lines = text.split(/\r?\n/);
	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index] ?? "";
		const trimmed = line.trimStart();
		if (trimmed.startsWith("#") || trimmed.startsWith("!")) {
			continue;
		}
		for (const match of line.matchAll(PLACEHOLDER_ENV)) {
			const name = match[1];
			if (name !== undefined && !firstLineByName.has(name)) {
				firstLineByName.set(name, index + 1);
			}
		}
	}
	return [...firstLineByName.entries()]
		.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
		.map(([name, line]) => ({
			name,
			source: `${relativePath}:${line}`,
			sensitive: isSensitiveName(name),
			basis: "heuristic" as const,
			confidence: "medium" as const,
		}));
}

const CONFIG_BASENAME =
	/^(?:application|bootstrap)(?:-([A-Za-z0-9_.-]+))?\.(properties|ya?ml)$/;

export function configProfileOf(
	relativePath: string,
): string | null | undefined {
	const match = CONFIG_BASENAME.exec(path.posix.basename(relativePath));
	if (match === null) {
		return undefined;
	}
	const profile = match[1];
	return profile !== undefined && profile.length > 0 ? profile : null;
}

export function isSpringConfigFile(relativePath: string): boolean {
	return CONFIG_BASENAME.test(path.posix.basename(relativePath));
}

function hasOddTrailingBackslashes(line: string): boolean {
	let count = 0;
	for (let index = line.length - 1; index >= 0; index -= 1) {
		if (line[index] === "\\") {
			count += 1;
		} else {
			break;
		}
	}
	return count % 2 === 1;
}

function logicalPropertyLines(text: string): string[] {
	const physical = text.split(/\r?\n/);
	const lines: string[] = [];
	let pending = "";
	for (const line of physical) {
		if (pending.length > 0) {
			pending += line;
		} else {
			pending = line;
		}
		if (hasOddTrailingBackslashes(pending)) {
			pending = pending.slice(0, -1);
			continue;
		}
		lines.push(pending);
		pending = "";
	}
	if (pending.length > 0) {
		lines.push(pending);
	}
	return lines;
}

function splitPropertyLine(
	line: string,
): { key: string; value: string } | null {
	let index = 0;
	let escaped = false;
	while (index < line.length) {
		const character = line[index] ?? "";
		if (escaped) {
			escaped = false;
			index += 1;
			continue;
		}
		if (character === "\\") {
			escaped = true;
			index += 1;
			continue;
		}
		if (character === "=" || character === ":" || /\s/.test(character)) {
			break;
		}
		index += 1;
	}
	const key = line.slice(0, index).trim();
	if (key.length === 0) {
		return null;
	}
	let cursor = index;
	while (cursor < line.length && /\s/.test(line[cursor] ?? "")) {
		cursor += 1;
	}
	if (cursor < line.length && (line[cursor] === "=" || line[cursor] === ":")) {
		cursor += 1;
		while (cursor < line.length && /\s/.test(line[cursor] ?? "")) {
			cursor += 1;
		}
	}
	return { key, value: line.slice(cursor).trim() };
}

function parseProperties(text: string): {
	keys: string[];
	basePath: string | null;
} {
	const keys = new Set<string>();
	let basePath: string | null = null;
	for (const rawLine of logicalPropertyLines(text)) {
		const trimmedStart = rawLine.trimStart();
		if (
			trimmedStart.length === 0 ||
			trimmedStart.startsWith("#") ||
			trimmedStart.startsWith("!")
		) {
			continue;
		}
		const parsed = splitPropertyLine(rawLine);
		if (parsed === null) {
			continue;
		}
		keys.add(parsed.key);
		if (
			parsed.key === "server.servlet.context-path" &&
			parsed.value.length > 0
		) {
			basePath = parsed.value;
		}
	}
	return { keys: uniqueSorted([...keys]), basePath };
}

function yamlContextPath(value: unknown): string | null {
	if (!isRecord(value)) {
		return null;
	}
	const flat = value["server.servlet.context-path"];
	if (typeof flat === "string" && flat.trim().length > 0) {
		return flat.trim();
	}
	let current: unknown = value;
	for (const segment of ["server", "servlet", "context-path"]) {
		if (!isRecord(current)) {
			return null;
		}
		current = current[segment];
	}
	return typeof current === "string" && current.trim().length > 0
		? current.trim()
		: null;
}

export async function readConfigFile(
	context: DetectorContext,
	relativePath: string,
): Promise<ParsedConfigFile | null> {
	const profile = configProfileOf(relativePath);
	if (profile === undefined) {
		return null;
	}
	const text = await readOptionalText(context, relativePath, {
		warnOnBinary: true,
	});
	if (text === null) {
		return null;
	}
	const extension = path.posix.extname(relativePath).toLowerCase();
	if (extension === ".properties") {
		const parsed = parseProperties(text);
		return {
			profile,
			...parsed,
			env: extractPlaceholderEnvs(relativePath, text),
		};
	}

	try {
		const documents = parseAllDocuments(text, { strict: true });
		const keys = new Set<string>();
		let basePath: string | null = null;
		let invalid = false;
		for (const document of documents) {
			if (document.errors.length > 0) {
				invalid = true;
				break;
			}
			const value: unknown = document.toJS();
			if (value === null || value === undefined) {
				continue;
			}
			collectYamlKeys(value, "", keys);
			const contextPath = yamlContextPath(value);
			if (contextPath !== null) {
				basePath = contextPath;
			}
		}
		if (invalid) {
			context.warn(`skipping malformed ${relativePath}: invalid YAML config`);
			return null;
		}
		return {
			profile,
			keys: uniqueSorted([...keys]),
			basePath,
			env: extractPlaceholderEnvs(relativePath, text),
		};
	} catch {
		context.warn(`skipping malformed ${relativePath}: invalid YAML config`);
		return null;
	}
}

export interface ComponentConfigAccumulator {
	keys: Set<string>;
	profiles: Set<string>;
	basePath: string | null;
}

export function mergeConfigFile(
	accumulator: ComponentConfigAccumulator,
	file: ParsedConfigFile,
	redact: (value: string) => string,
): void {
	for (const key of file.keys) {
		accumulator.keys.add(key);
	}
	if (file.profile !== null) {
		accumulator.profiles.add(file.profile);
	}
	if (file.basePath !== null) {
		accumulator.basePath = redact(file.basePath);
	}
}

export function finalizeConfig(accumulator: ComponentConfigAccumulator): {
	keys: string[];
	profiles: string[];
	basePath: string | null;
} {
	return {
		keys: uniqueSorted([...accumulator.keys]),
		profiles: uniqueSorted([...accumulator.profiles]),
		basePath: accumulator.basePath,
	};
}
