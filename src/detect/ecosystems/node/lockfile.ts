import { parseAllDocuments } from "yaml";
import { FileTooLargeError } from "../../files.ts";
import type { DetectorContext } from "../../registry.ts";
import { isRecord } from "./package-json.ts";

/**
 * pnpm lockfile resolution.
 *
 * Supports the `importers` layout used by pnpm lockfile v6 and v9:
 *
 * ```yaml
 * importers:
 *   apps/server:
 *     dependencies:
 *       hono:
 *         specifier: ^5.0.0
 *         version: 5.2.0
 * ```
 *
 * Only resolved semver versions are used. Peer suffixes (`5.2.0(react@18.2.0)`)
 * are stripped, `npm:` aliases resolve to the aliased version, and `link:`,
 * `file:`, `workspace:`, and `portal:` entries are skipped (internal/workspace
 * dependencies stay `declared`). The lockfile only fills `resolved`; the
 * specifier still comes from `package.json` (including catalog resolution).
 *
 * Missing lockfile -> no resolution. Malformed/oversized lockfile -> a warning
 * on stderr and declared-only output (it is an optional file, not fatal).
 */

const SEMVER = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

const NON_SEMVER_PROTOCOLS = [
	"link:",
	"file:",
	"workspace:",
	"portal:",
	"catalog:",
];

/** importer path (`.` or `apps/server`) -> dependency name -> resolved version */
export type PnpmLockResolution = Map<string, Map<string, string>>;

function stripPeerSuffix(version: string): string {
	const paren = version.indexOf("(");
	return paren === -1 ? version : version.slice(0, paren);
}

function normalizeVersion(raw: unknown): string | null {
	if (typeof raw !== "string") {
		return null;
	}
	let version = raw.trim();
	if (version.length === 0) {
		return null;
	}
	if (NON_SEMVER_PROTOCOLS.some((prefix) => version.startsWith(prefix))) {
		return null;
	}
	if (version.startsWith("npm:")) {
		const alias = version.slice("npm:".length);
		const at = alias.lastIndexOf("@");
		if (at <= 0) {
			return null;
		}
		version = alias.slice(at + 1);
	}
	version = stripPeerSuffix(version);
	return SEMVER.test(version) ? version : null;
}

function parseImporter(value: unknown): Map<string, string> {
	const resolved = new Map<string, string>();
	if (!isRecord(value)) {
		return resolved;
	}
	for (const field of [
		"dependencies",
		"devDependencies",
		"optionalDependencies",
	]) {
		const dependencies = value[field];
		if (!isRecord(dependencies)) {
			continue;
		}
		for (const [name, entry] of Object.entries(dependencies)) {
			if (!isRecord(entry) || resolved.has(name)) {
				continue;
			}
			const version = normalizeVersion(entry.version);
			if (version !== null) {
				resolved.set(name, version);
			}
		}
	}
	return resolved;
}

export async function loadPnpmLock(
	context: DetectorContext,
): Promise<PnpmLockResolution | null> {
	if (!context.files.has("pnpm-lock.yaml")) {
		return null;
	}

	let text: string | null;
	try {
		text = await context.read("pnpm-lock.yaml");
	} catch (error) {
		if (error instanceof FileTooLargeError) {
			context.warn(`skipping pnpm-lock.yaml resolution: ${error.message}`);
			return null;
		}
		throw error;
	}
	if (text === null) {
		context.warn("skipping pnpm-lock.yaml resolution: file is not UTF-8 text");
		return null;
	}

	const documents: Record<string, unknown>[] = [];
	try {
		for (const document of parseAllDocuments(text, { strict: true })) {
			if (document.errors.length > 0) {
				context.warn(
					`skipping pnpm-lock.yaml resolution: ${document.errors[0]?.message ?? "invalid YAML"}`,
				);
				return null;
			}
			const value: unknown = document.toJS();
			if (value === null || value === undefined) {
				continue;
			}
			if (!isRecord(value)) {
				context.warn("skipping pnpm-lock.yaml resolution: expected a mapping");
				return null;
			}
			documents.push(value);
		}
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		context.warn(`skipping pnpm-lock.yaml resolution: ${detail}`);
		return null;
	}
	if (documents.length === 0) {
		context.warn("skipping pnpm-lock.yaml resolution: expected a mapping");
		return null;
	}

	const resolution: PnpmLockResolution = new Map();
	let sawImporters = false;
	for (const document of documents) {
		const importers = document.importers;
		if (!isRecord(importers)) {
			continue;
		}
		sawImporters = true;
		for (const [importer, value] of Object.entries(importers)) {
			const parsed = parseImporter(value);
			const existing = resolution.get(importer);
			if (existing === undefined) {
				resolution.set(importer, parsed);
				continue;
			}
			for (const [name, version] of parsed) {
				if (!existing.has(name)) {
					existing.set(name, version);
				}
			}
		}
	}
	if (!sawImporters) {
		// pnpm lockfile v5 and older keep top-level dependency maps instead of
		// importers; those are out of scope for v1.
		return new Map();
	}
	return resolution;
}
