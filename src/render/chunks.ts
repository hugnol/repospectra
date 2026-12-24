import type { Manifest } from "../manifest/schema.ts";
import type { Renderer } from "./index.ts";
import { sortValue } from "./json.ts";

type Record0 = Record<string, unknown>;

function systemChunk(manifest: Manifest): Record0 {
	const generatedAt = manifest.generatedAt;
	return {
		type: "system",
		schemaVersion: manifest.schemaVersion,
		generator: sortValue(manifest.generator, "generator") as Record0,
		...(generatedAt === undefined ? {} : { generatedAt }),
		repository: sortValue(manifest.repository, "repository") as Record0,
		system: sortValue(manifest.system, "system") as Record0,
		graph: sortValue(manifest.graph, "graph") as Record0,
	};
}

function componentChunk(
	manifest: Manifest,
	component: Manifest["components"][number],
): Record0 {
	return {
		type: "component",
		schemaVersion: manifest.schemaVersion,
		...(sortValue(component, "component") as Record0),
	};
}

/**
 * Chunks renderer: newline-delimited JSON (NDJSON) for streaming/RAG consumers.
 *
 * Line 1 is a self-describing system record carrying the repository-level
 * facts and `graph.edges`; every following line is one flattened, self-contained
 * component record. Each record repeats `type` and `schemaVersion` so a line can
 * be processed or filtered in isolation. Key ordering matches the JSON renderer
 * via the shared `sortValue`, and components keep the builder's sorted order, so
 * output is byte-for-byte deterministic. Values are the already-redacted,
 * validated manifest fields; this renderer adds no new leak surface.
 */
export const chunksRenderer: Renderer = {
	format: "chunks",
	extension: ".ndjson",
	render(manifest: Manifest): string {
		const lines = [
			JSON.stringify(systemChunk(manifest)),
			...manifest.components.map((component) =>
				JSON.stringify(componentChunk(manifest, component)),
			),
		];
		return `${lines.join("\n")}\n`;
	},
};
