import type { Confidence, EnvVar } from "../../../manifest/schema.ts";
import { isDeniedPath, isEnvKeySource } from "../../../util/deny.ts";
import { isSensitiveName } from "../../../util/redact.ts";
import { compareStrings, createOwnership } from "../../ownership.ts";
import type { DetectorContext } from "../../registry.ts";
import {
	isBuildNoiseDirectory,
	isRustSource,
	isTestSource,
	readOptionalText,
} from "./common.ts";

/**
 * Rust environment-variable name detector.
 *
 * Declared names come only from `.env.schema` / `.env.example` files (values
 * are discarded and never emitted). Heuristic names come from static Rust
 * references: `std::env::var("NAME")`, `env::var("NAME")`, `var_os`, and the
 * compile-time `env!("NAME")` / `option_env!("NAME")` macros. Dynamic
 * expressions are ignored. Heuristic findings use `confidence: "medium"`.
 */

export interface EnvComponent {
	id: string;
	dir: string;
}

interface Candidate {
	name: string;
	source: string;
	sensitive: boolean;
	basis: "declared" | "heuristic";
	confidence?: Confidence;
}

const ENV_REFERENCE =
	/\b(?:std::env|env)::(?:var|var_os)\s*\(\s*"([A-Za-z_][A-Za-z0-9_]*)"|\b(?:option_)?env!\s*\(\s*"([A-Za-z_][A-Za-z0-9_]*)"/g;

function parseEnvNames(text: string): string[] {
	const names = new Set<string>();
	for (const rawLine of text.split(/\r?\n/)) {
		let line = rawLine.trim();
		if (line.length === 0 || line.startsWith("#")) {
			continue;
		}
		if (line.startsWith("export ")) {
			line = line.slice("export ".length).trim();
		}
		const equals = line.indexOf("=");
		if (equals === -1) {
			continue;
		}
		const name = line.slice(0, equals).trim();
		if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
			names.add(name);
		}
	}
	return [...names].sort(compareStrings);
}

function addCandidate(
	byName: Map<string, Candidate>,
	candidate: Candidate,
): void {
	const existing = byName.get(candidate.name);
	if (existing === undefined) {
		byName.set(candidate.name, candidate);
		return;
	}
	if (existing.basis === "declared" && candidate.basis === "heuristic") {
		return;
	}
	if (existing.basis === "heuristic" && candidate.basis === "declared") {
		byName.set(candidate.name, candidate);
		return;
	}
	if (candidate.source < existing.source) {
		byName.set(candidate.name, candidate);
	}
}

function maskCommentsForEnv(text: string): string {
	return text
		.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "))
		.replace(/\/\/[^\n]*/g, (match) => " ".repeat(match.length));
}

function scanReferences(
	text: string,
	relativePath: string,
	byName: Map<string, Candidate>,
): void {
	const masked = maskCommentsForEnv(text);
	let lastIndex = 0;
	let line = 1;
	for (const match of masked.matchAll(ENV_REFERENCE)) {
		const index = match.index ?? 0;
		for (let cursor = lastIndex; cursor < index; cursor += 1) {
			if (masked[cursor] === "\n") {
				line += 1;
			}
		}
		lastIndex = index;
		const name = match[1] ?? match[2];
		if (name === undefined || name.length === 0) {
			continue;
		}
		addCandidate(byName, {
			name,
			source: `${relativePath}:${line}`,
			sensitive: isSensitiveName(name),
			basis: "heuristic",
			confidence: "medium",
		});
	}
}

export async function detectEnv(
	context: DetectorContext,
	components: readonly EnvComponent[],
): Promise<Map<string, EnvVar[]>> {
	const owner = createOwnership(components.map((component) => component.dir));
	const byComponent = new Map<string, Map<string, Candidate>>();
	const bucketFor = (id: string): Map<string, Candidate> => {
		let bucket = byComponent.get(id);
		if (bucket === undefined) {
			bucket = new Map<string, Candidate>();
			byComponent.set(id, bucket);
		}
		return bucket;
	};

	for (const relativePath of context.files.paths) {
		if (!isEnvKeySource(relativePath)) {
			continue;
		}
		const ownerId = owner(relativePath);
		if (ownerId === null) {
			continue;
		}
		const text = await readOptionalText(context, relativePath, {
			warnOnBinary: true,
		});
		if (text === null) {
			continue;
		}
		for (const name of parseEnvNames(text)) {
			addCandidate(bucketFor(ownerId), {
				name,
				source: relativePath,
				sensitive: isSensitiveName(name),
				basis: "declared",
			});
		}
	}

	for (const relativePath of context.files.paths) {
		if (
			!isRustSource(relativePath) ||
			isTestSource(relativePath) ||
			isBuildNoiseDirectory(relativePath) ||
			isDeniedPath(relativePath)
		) {
			continue;
		}
		const ownerId = owner(relativePath);
		if (ownerId === null) {
			continue;
		}
		const text = await readOptionalText(context, relativePath, {
			warnOnBinary: true,
		});
		if (text === null) {
			continue;
		}
		scanReferences(text, relativePath, bucketFor(ownerId));
	}

	const result = new Map<string, EnvVar[]>();
	for (const [id, candidates] of byComponent) {
		const sorted = [...candidates.values()].sort(
			(left, right) =>
				compareStrings(left.name, right.name) ||
				compareStrings(left.source, right.source),
		);
		result.set(
			id,
			sorted.map((candidate) => {
				const envVar: EnvVar = {
					name: candidate.name,
					source: candidate.source,
					sensitive: candidate.sensitive,
					basis: candidate.basis,
				};
				if (candidate.confidence !== undefined) {
					envVar.confidence = candidate.confidence;
				}
				return envVar;
			}),
		);
	}
	return result;
}
