import path from "node:path";
import { parseAllDocuments } from "yaml";
import type { Component, EnvVar } from "../manifest/schema.ts";
import { isDeniedPath } from "../util/deny.ts";
import { isSensitiveName } from "../util/redact.ts";
import { collectYamlKeys } from "../util/yaml.ts";
import { FileTooLargeError } from "./files.ts";
import { compareStrings, createOwnership, joinPath } from "./ownership.ts";
import type { DetectionSystemHints, DetectorContext } from "./registry.ts";

/**
 * Universal Helm chart enrichment.
 *
 * Charts are detected by `Chart.yaml` files. For each chart this extracts:
 * - `helm` component framework tag and `helm` system build-system hint;
 * - config key names from the chart's `values.yaml` (values are discarded);
 * - environment-variable names declared under `env:` blocks in chart
 *   template YAML files, marked `basis: "declared"`.
 *
 * Helm templates are scanned as text (no templating, no execution). Nothing
 * is read from denied files and no values leave this module.
 */

const NOISE_SEGMENTS = new Set([
	"node_modules",
	".git",
	"target",
	"vendor",
	"dist",
	"build",
	".venv",
	"venv",
]);

export interface HelmDetectionResult {
	components: Component[];
	system?: DetectionSystemHints;
}

function isNoisePath(relativePath: string): boolean {
	return relativePath
		.split("/")
		.slice(0, -1)
		.some((segment) => NOISE_SEGMENTS.has(segment.toLowerCase()));
}

function isChartPath(relativePath: string): boolean {
	return (
		path.posix.basename(relativePath) === "Chart.yaml" &&
		!isNoisePath(relativePath) &&
		!isDeniedPath(relativePath)
	);
}

function dirOf(relativePath: string): string {
	const dirname = path.posix.dirname(relativePath);
	return dirname === "." || dirname === "" ? "." : dirname;
}

async function safeRead(
	context: DetectorContext,
	relativePath: string,
): Promise<string | null> {
	try {
		return await context.read(relativePath);
	} catch (error) {
		if (error instanceof FileTooLargeError) {
			context.warn(`skipping helm file ${relativePath}: ${error.message}`);
			return null;
		}
		throw error;
	}
}

function parseYamlObjects(
	context: DetectorContext,
	relativePath: string,
	text: string,
): Record<string, unknown>[] | null {
	try {
		const documents = parseAllDocuments(text, { strict: true });
		const objects: Record<string, unknown>[] = [];
		for (const document of documents) {
			if (document.errors.length > 0) {
				context.warn(`skipping malformed ${relativePath}: invalid YAML`);
				return null;
			}
			const value: unknown = document.toJS();
			if (value === null || value === undefined) {
				continue;
			}
			if (typeof value !== "object" || value === null || Array.isArray(value)) {
				context.warn(`skipping malformed ${relativePath}: invalid YAML`);
				return null;
			}
			objects.push(value as Record<string, unknown>);
		}
		return objects;
	} catch {
		context.warn(`skipping malformed ${relativePath}: invalid YAML`);
		return null;
	}
}

function isHelmChart(objects: readonly Record<string, unknown>[]): boolean {
	const first = objects[0];
	if (first === undefined) {
		return false;
	}
	const apiVersion = first.apiVersion;
	const name = first.name;
	return (
		(typeof apiVersion === "string" && apiVersion.trim().length > 0) ||
		(typeof name === "string" && name.trim().length > 0)
	);
}

function extractTemplateEnvNames(text: string): string[] {
	const names = new Set<string>();
	let envBlockIndent: number | null = null;
	for (const rawLine of text.split(/\r?\n/)) {
		const trimmed = rawLine.trim();
		if (trimmed.length === 0 || trimmed.startsWith("#")) {
			continue;
		}
		const indent = rawLine.length - rawLine.trimStart().length;
		// Helm control lines inside an env block do not close the block.
		if (trimmed.startsWith("{{")) {
			continue;
		}
		if (envBlockIndent !== null && indent <= envBlockIndent) {
			envBlockIndent = null;
		}
		if (/^env:\s*(?:#.*)?$/.test(trimmed)) {
			envBlockIndent = indent;
			continue;
		}
		if (envBlockIndent !== null && indent > envBlockIndent) {
			const match =
				/^-\s*name:\s*["']?([A-Za-z_][A-Za-z0-9_]*)["']?\s*(?:#.*)?$/.exec(
					trimmed,
				);
			const name = match?.[1];
			if (name !== undefined) {
				names.add(name);
			}
		}
	}
	return [...names].sort(compareStrings);
}

function addUniqueEnv(target: EnvVar[], envVar: EnvVar): void {
	const exists = target.some(
		(item) => item.name === envVar.name && item.source === envVar.source,
	);
	if (!exists) {
		target.push(envVar);
	}
}

export async function detectHelm(
	context: DetectorContext,
	components: readonly Component[],
): Promise<HelmDetectionResult> {
	const chartPaths = context.files.paths
		.filter(isChartPath)
		.sort(compareStrings);
	if (chartPaths.length === 0) {
		return { components: [...components] };
	}

	const ownership = createOwnership(
		components.map((component) => component.path),
	);
	const byId = new Map<string, Component>();
	for (const component of components) {
		byId.set(component.id, {
			...component,
			frameworks: component.frameworks.map((item) => ({ ...item })),
			env: component.env.map((item) => ({ ...item })),
			config: {
				...component.config,
				keys: [...component.config.keys],
				profiles: [...component.config.profiles],
			},
		});
	}

	const fileSet = new Set(context.files.paths);
	let foundChart = false;

	for (const chartPath of chartPaths) {
		const text = await safeRead(context, chartPath);
		if (text === null) {
			continue;
		}
		const chartObjects = parseYamlObjects(context, chartPath, text);
		if (chartObjects === null) {
			continue;
		}
		if (!isHelmChart(chartObjects)) {
			context.warn(`skipping ${chartPath}: not a Helm chart`);
			continue;
		}
		foundChart = true;
		const chartDir = dirOf(chartPath);
		const ownerId = ownership(chartPath);
		const component = ownerId === null ? undefined : byId.get(ownerId);
		if (component === undefined) {
			continue;
		}

		if (!component.frameworks.some((item) => item.name === "helm")) {
			component.frameworks.push({
				name: "helm",
				version: null,
				basis: "declared",
			});
		}

		const valuesPath = joinPath(chartDir, "values.yaml");
		if (fileSet.has(valuesPath) && !isDeniedPath(valuesPath)) {
			const valuesText = await safeRead(context, valuesPath);
			if (valuesText !== null) {
				const valueObjects = parseYamlObjects(context, valuesPath, valuesText);
				if (valueObjects !== null) {
					const keys = new Set<string>(component.config.keys);
					for (const object of valueObjects) {
						collectYamlKeys(object, "", keys);
					}
					component.config.keys = [...keys];
				}
			}
		}

		const templatesPrefix = joinPath(chartDir, "templates");
		const templateFiles = context.files.paths
			.filter((relativePath) => {
				const normalized = relativePath.replace(/\\/g, "/");
				if (!normalized.startsWith(`${templatesPrefix}/`)) {
					return false;
				}
				if (isDeniedPath(relativePath)) {
					return false;
				}
				const extension = path.posix.extname(normalized).toLowerCase();
				return extension === ".yaml" || extension === ".yml";
			})
			.sort(compareStrings);
		for (const relativePath of templateFiles) {
			const templateText = await safeRead(context, relativePath);
			if (templateText === null) {
				continue;
			}
			for (const name of extractTemplateEnvNames(templateText)) {
				addUniqueEnv(component.env, {
					name,
					source: relativePath,
					sensitive: isSensitiveName(name),
					basis: "declared",
				});
			}
		}
	}

	const enriched = [...byId.values()];
	// Preserve any components that were not cloned (e.g. duplicate ids are not
	// expected from detectors, but order is retained deterministically).
	enriched.sort((left, right) => compareStrings(left.id, right.id));
	return {
		components: enriched,
		...(foundChart ? { system: { buildSystems: ["helm"] } } : {}),
	};
}
