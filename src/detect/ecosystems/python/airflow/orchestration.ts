import type { AirflowInfo } from "../../../../manifest/schema.ts";
import { extractAirflowDags } from "./dags.ts";
import { buildImportResolver } from "./imports.ts";
import { extractAirflowConnections, extractAirflowPlugins } from "./plugins.ts";
import { tokenizePython } from "./syntax.ts";

export interface AirflowFileExtraction {
	airflow: AirflowInfo | null;
	dagEntrypoint: boolean;
}

export function isAirflowDagPath(relativePath: string): boolean {
	if (!relativePath.endsWith(".py")) {
		return false;
	}
	return relativePath.split("/").slice(0, -1).includes("dags");
}

/** Run all Airflow extractors over one already-read, size-limited Python file. */
export function extractAirflowFile(
	relativePath: string,
	text: string,
	redact: (value: string) => string,
): AirflowFileExtraction {
	const tokens = tokenizePython(text);
	const imports = buildImportResolver(tokens);
	const dags = extractAirflowDags(relativePath, tokens, imports, redact);
	const plugins = extractAirflowPlugins(relativePath, tokens, imports);
	const connections = extractAirflowConnections(
		relativePath,
		tokens,
		imports,
		redact,
	);
	const hasFacts =
		dags.length > 0 || plugins.length > 0 || connections.length > 0;
	return {
		airflow: hasFacts ? { dags, plugins, connections } : null,
		dagEntrypoint: dags.length > 0 && isAirflowDagPath(relativePath),
	};
}
