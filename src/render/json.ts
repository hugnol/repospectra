import type { Manifest } from "../manifest/schema.ts";
import type { Renderer } from "./index.ts";

const ROOT_ORDER = [
	"schemaVersion",
	"generator",
	"generatedAt",
	"repository",
	"system",
	"components",
	"graph",
] as const;

const OBJECT_ORDERS: Record<string, readonly string[]> = {
	generator: ["name", "version"],
	repository: ["name", "root", "vcs"],
	vcs: ["type", "remote", "head", "branch"],
	system: [
		"id",
		"name",
		"description",
		"languages",
		"runtimes",
		"packageManagers",
		"buildSystems",
		"frameworks",
		"databases",
	],
	language: ["name", "files"],
	framework: ["name", "version", "basis"],
	runtime: ["name", "version", "basis"],
	systemDatabase: ["engine", "orm"],
	component: [
		"id",
		"name",
		"path",
		"kind",
		"ecosystem",
		"language",
		"runtime",
		"entrypoints",
		"scripts",
		"dependencies",
		"frameworks",
		"env",
		"config",
		"routes",
		"database",
		"docs",
		"airflow",
	],
	dependencies: ["runtime", "dev", "internal"],
	dependency: ["name", "specifier", "resolved", "scope", "managed", "basis"],
	env: ["name", "source", "sensitive", "basis", "confidence"],
	config: ["keys", "profiles", "basePath"],
	route: ["method", "path", "source", "framework", "confidence", "basis"],
	database: ["engine", "orm", "migrations", "tables"],
	table: ["name", "source", "basis"],
	docs: ["readme", "files"],
	airflow: ["dags", "plugins", "connections"],
	airflowDag: [
		"id",
		"source",
		"schedule",
		"tasks",
		"taskGroups",
		"dependencies",
		"producedAssets",
		"consumedAssets",
		"basis",
		"confidence",
	],
	airflowTask: ["id", "operator", "source"],
	airflowDependency: ["from", "to", "source"],
	airflowProducedAsset: [
		"name",
		"uri",
		"group",
		"tasks",
		"source",
		"basis",
		"confidence",
	],
	airflowConsumedAsset: [
		"name",
		"uri",
		"group",
		"via",
		"source",
		"basis",
		"confidence",
	],
	airflowPlugin: ["name", "source", "basis", "confidence"],
	airflowConnection: ["id", "source", "basis", "confidence"],
	graph: ["edges"],
	edge: ["from", "to", "type"],
};

const ITEM_ORDERS: Record<string, string> = {
	components: "component",
	languages: "language",
	frameworks: "framework",
	runtimes: "runtime",
	databases: "systemDatabase",
	runtime: "dependency",
	dev: "dependency",
	internal: "dependency",
	env: "env",
	routes: "route",
	tables: "table",
	dags: "airflowDag",
	tasks: "airflowTask",
	dependencies: "airflowDependency",
	producedAssets: "airflowProducedAsset",
	consumedAssets: "airflowConsumedAsset",
	plugins: "airflowPlugin",
	connections: "airflowConnection",
	edges: "edge",
};

function compareStrings(left: string, right: string): number {
	if (left < right) {
		return -1;
	}
	if (left > right) {
		return 1;
	}
	return 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function itemKeyFor(parentKey: string | null): string | null {
	if (parentKey === null) {
		return null;
	}
	return ITEM_ORDERS[parentKey] ?? null;
}

function objectOrderFor(key: string | null): readonly string[] | null {
	if (key === null) {
		return ROOT_ORDER;
	}
	return OBJECT_ORDERS[key] ?? null;
}

/**
 * Recursively reorder a value's keys into the canonical order above. Shared
 * with the chunks renderer so both formats emit identical key ordering.
 */
export function sortValue(value: unknown, key: string | null): unknown {
	if (Array.isArray(value)) {
		const itemKey = itemKeyFor(key);
		return value.map((item) => sortValue(item, itemKey));
	}
	if (!isRecord(value)) {
		return value;
	}

	const order = objectOrderFor(key);
	const keys = Object.keys(value);
	keys.sort((left, right) => {
		if (order !== null) {
			const leftIndex = order.indexOf(left);
			const rightIndex = order.indexOf(right);
			const leftRank = leftIndex === -1 ? order.length : leftIndex;
			const rightRank = rightIndex === -1 ? order.length : rightIndex;
			if (leftRank !== rightRank) {
				return leftRank - rightRank;
			}
		}
		return compareStrings(left, right);
	});

	const sorted: Record<string, unknown> = {};
	for (const childKey of keys) {
		sorted[childKey] = sortValue(value[childKey], childKey);
	}
	return sorted;
}

/**
 * JSON renderer: 2-space indent, trailing newline, and a canonical key order
 * (schema order for known objects, alphabetical for free-form maps such as
 * `scripts`). Arrays keep the builder's order.
 */
export const jsonRenderer: Renderer = {
	format: "json",
	extension: ".json",
	render(manifest: Manifest): string {
		return `${JSON.stringify(sortValue(manifest, null), null, 2)}\n`;
	},
};
