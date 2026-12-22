import type {
	Component,
	Framework,
	GraphEdge,
	SystemDatabase,
} from "../manifest/schema.ts";
import { goDetector } from "./ecosystems/go/index.ts";
import { javaDetector } from "./ecosystems/java/index.ts";
import { nodeDetector } from "./ecosystems/node/index.ts";
import { pythonDetector } from "./ecosystems/python/index.ts";
import { rustDetector } from "./ecosystems/rust/index.ts";
import type { FileIndex } from "./files.ts";
import type { GitClient } from "./git.ts";

/**
 * Which detectors/extractors are enabled for this scan. Mirrors the config's
 * `detectors` map so ecosystem detectors can gate sub-extractors (env, routes,
 * database) without importing config types.
 */
export type DetectorFlags = Record<
	| "node"
	| "java"
	| "python"
	| "airflow"
	| "go"
	| "rust"
	| "routes"
	| "database"
	| "config"
	| "docs",
	boolean
>;

export interface DetectorContext {
	root: string;
	files: FileIndex;
	git: GitClient;
	read(path: string): Promise<string | null>;
	readJson<T = unknown>(path: string): Promise<T | null>;
	warn(message: string): void;
	redact(value: string): string;
	limits: { maxFiles: number; maxFileBytes: number };
	detectors: DetectorFlags;
}

/**
 * System-level facts a detector contributes in addition to components/edges.
 * The builder aggregates and dedupes these into `system`.
 */
export interface DetectionSystemHints {
	rootPackageName?: string | null;
	packageManagers?: string[];
	buildSystems?: string[];
	frameworks?: Framework[];
	databases?: SystemDatabase[];
	description?: string | null;
}

export interface DetectionResult {
	components: Component[];
	edges: GraphEdge[];
	system?: DetectionSystemHints;
}

export interface EcosystemDetector {
	id: string;
	markers: string[];
	detect(context: DetectorContext): Promise<DetectionResult>;
}

const detectors = new Map<string, EcosystemDetector>();

export function registerDetector(detector: EcosystemDetector): void {
	if (detectors.has(detector.id)) {
		throw new Error(`Detector "${detector.id}" is already registered`);
	}
	detectors.set(detector.id, detector);
}

export function getDetector(id: string): EcosystemDetector | undefined {
	return detectors.get(id);
}

export function listDetectors(): EcosystemDetector[] {
	return [...detectors.values()].sort((left, right) => {
		if (left.id < right.id) {
			return -1;
		}
		if (left.id > right.id) {
			return 1;
		}
		return 0;
	});
}

registerDetector(nodeDetector);
registerDetector(goDetector);
registerDetector(javaDetector);
registerDetector(pythonDetector);
registerDetector(rustDetector);
