import type {
	AirflowConnection,
	AirflowPlugin,
} from "../../../../manifest/schema.ts";
import { AssetResolver } from "./assets.ts";
import type { ImportResolver } from "./imports.ts";
import {
	type PythonToken,
	parseCall,
	parseQualifiedName,
	positionalArguments,
	sourceFor,
	splitSegments,
} from "./syntax.ts";

function isPluginBase(imports: ImportResolver, name: string): boolean {
	const resolved = imports.resolve(name);
	return (
		(resolved.split(".").at(-1) ?? "") === "AirflowPlugin" &&
		(resolved.startsWith("airflow.") ||
			(resolved === name && imports.hasAirflowImport))
	);
}

export function extractAirflowPlugins(
	relativePath: string,
	tokens: readonly PythonToken[],
	imports: ImportResolver,
): AirflowPlugin[] {
	if (!imports.hasAirflowImport) {
		return [];
	}
	const plugins: AirflowPlugin[] = [];
	for (let index = 0; index + 3 < tokens.length; index += 1) {
		if (
			tokens[index]?.value !== "class" ||
			tokens[index + 1]?.kind !== "identifier" ||
			tokens[index + 2]?.value !== "("
		) {
			continue;
		}
		const open = index + 2;
		const close = tokens[open]?.pair;
		if (close === null || close === undefined) {
			continue;
		}
		const bases = splitSegments(tokens, open + 1, close);
		const matches = bases.some((base) => {
			const name = parseQualifiedName(tokens, base.start);
			return (
				name !== null &&
				name.end === base.end &&
				isPluginBase(imports, name.name)
			);
		});
		const nameToken = tokens[index + 1];
		if (!matches || nameToken === undefined) {
			continue;
		}
		plugins.push({
			name: nameToken.value,
			source: sourceFor(relativePath, nameToken),
			basis: "heuristic",
			confidence: "medium",
		});
	}
	return plugins;
}

export function extractAirflowConnections(
	relativePath: string,
	tokens: readonly PythonToken[],
	imports: ImportResolver,
	redact: (value: string) => string,
): AirflowConnection[] {
	const connections: AirflowConnection[] = [];
	for (const token of tokens) {
		if (token.kind !== "identifier" && token.kind !== "string") {
			continue;
		}
		const match = /^AIRFLOW_CONN_([A-Z0-9_]+)$/.exec(token.value);
		const suffix = match?.[1];
		if (suffix === undefined || suffix.length === 0) {
			continue;
		}
		connections.push({
			id: suffix.toLowerCase(),
			source: sourceFor(relativePath, token),
			basis: "heuristic",
			confidence: "medium",
		});
	}

	if (!imports.hasAirflowImport) {
		return connections;
	}
	const strings = new AssetResolver(relativePath, tokens, imports, redact);
	for (let index = 0; index < tokens.length; index += 1) {
		if (
			tokens[index - 1]?.value === "." ||
			tokens[index]?.kind !== "identifier"
		) {
			continue;
		}
		const call = parseCall(tokens, index);
		if (
			call === null ||
			(imports.resolve(call.name).split(".").at(-1) ?? "") !== "get_connection"
		) {
			continue;
		}
		const segment = positionalArguments(tokens, call)[0];
		const value = segment === undefined ? undefined : strings.string(segment);
		const sourceToken = tokens[call.start];
		if (
			typeof value !== "string" ||
			value.trim().length === 0 ||
			sourceToken === undefined
		) {
			continue;
		}
		connections.push({
			id: value.trim(),
			source: sourceFor(relativePath, sourceToken),
			basis: "heuristic",
			confidence: "medium",
		});
	}
	return connections;
}
