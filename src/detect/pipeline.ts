import type { Component, GraphEdge } from "../manifest/schema.ts";
import { detectDocs } from "./docs.ts";
import { detectHelm } from "./helm.ts";
import {
	type DetectionResult,
	type DetectionSystemHints,
	type DetectorContext,
	listDetectors,
} from "./registry.ts";

/**
 * Full detector pipeline shared by the CLI and the golden test.
 *
 * Runs registry detectors in deterministic order (gated by
 * `context.detectors`), then applies universal Helm enrichment (gated by the
 * `config` flag) and docs enrichment (gated by the `docs` flag), merging
 * system hints exactly once in a single place.
 */

export function mergeSystemHints(
	hints: readonly DetectionSystemHints[],
): DetectionSystemHints {
	let rootPackageName: string | null = null;
	let description: string | null = null;
	for (const hint of hints) {
		if (hint.rootPackageName !== undefined && hint.rootPackageName !== null) {
			rootPackageName = hint.rootPackageName;
		}
		if (
			description === null &&
			hint.description !== undefined &&
			hint.description !== null
		) {
			description = hint.description;
		}
	}
	return {
		rootPackageName,
		description,
		packageManagers: hints.flatMap((hint) => hint.packageManagers ?? []),
		buildSystems: hints.flatMap((hint) => hint.buildSystems ?? []),
		frameworks: hints.flatMap((hint) => hint.frameworks ?? []),
		databases: hints.flatMap((hint) => hint.databases ?? []),
	};
}

export async function runDetection(
	context: DetectorContext,
): Promise<DetectionResult> {
	let components: Component[] = [];
	const edges: GraphEdge[] = [];
	const hints: DetectionSystemHints[] = [];

	for (const detector of listDetectors()) {
		const enabled =
			context.detectors[detector.id as keyof DetectorContext["detectors"]] ??
			false;
		if (!enabled) {
			continue;
		}
		const result = await detector.detect(context);
		components.push(...result.components);
		edges.push(...result.edges);
		if (result.system !== undefined) {
			hints.push(result.system);
		}
	}

	let systemHints = mergeSystemHints(hints);
	if (context.detectors.config) {
		const helm = await detectHelm(context, components);
		components = helm.components;
		if (helm.system?.buildSystems !== undefined) {
			systemHints = {
				...systemHints,
				buildSystems: [
					...(systemHints?.buildSystems ?? []),
					...helm.system.buildSystems,
				],
			};
		}
	}
	if (context.detectors.docs) {
		const docs = await detectDocs(context, components);
		components = docs.components;
		systemHints = {
			...systemHints,
			description: docs.description ?? systemHints?.description ?? null,
		};
	}

	return { components, edges, system: systemHints };
}
