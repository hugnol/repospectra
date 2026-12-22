import type {
	AirflowConsumedAsset,
	AirflowProducedAsset,
	Component,
	Dependency,
	Framework,
	Manifest,
	RuntimeInfo,
} from "../manifest/schema.ts";
import type { Renderer } from "./index.ts";

/**
 * Markdown renderer: embedding-friendly, deterministic, and concise.
 *
 * Dependency rule: runtime dependencies are capped at the first 10 (already
 * sorted by name), internal workspace dependencies are all listed, and dev
 * dependencies are omitted (only a count is shown). Full lists stay in JSON.
 * Truncated runtime lists say "and N more (see JSON)".
 *
 * Script names are listed without their command values; command values stay in
 * JSON and are redacted there.
 */

const TOP_RUNTIME_DEPENDENCIES = 10;

function compareStrings(left: string, right: string): number {
	if (left < right) {
		return -1;
	}
	if (left > right) {
		return 1;
	}
	return 0;
}

function code(value: string): string {
	if (value.includes("`")) {
		return `\`\` ${value} \`\``;
	}
	return `\`${value}\``;
}

function formatDependency(dependency: Dependency): string {
	const specifier =
		dependency.specifier === null || dependency.specifier === undefined
			? ""
			: ` (${dependency.specifier})`;
	return `${code(dependency.name)}${specifier}`;
}

function formatFramework(framework: Framework): string {
	const version =
		framework.version === null || framework.version === undefined
			? ""
			: ` (${framework.version})`;
	return `${code(framework.name)}${version}`;
}

function formatRuntime(runtime: RuntimeInfo): string {
	const version =
		runtime.version === null || runtime.version === ""
			? "unknown"
			: runtime.version;
	return `${code(runtime.name)} ${version}`;
}

function formatOptional(value: string | null): string {
	return value === null || value === "" ? "unknown" : code(value);
}

function singleLine(value: string): string {
	return value.replace(/\s+/g, " ").trim();
}

function systemBlock(manifest: Manifest): string {
	const lines: string[] = ["## System", ""];
	const system = manifest.system;
	lines.push(`- **ID:** ${code(system.id)}`);
	if (system.description !== null && system.description !== "") {
		lines.push(`- **Description:** ${singleLine(system.description)}`);
	}

	const repository = manifest.repository;
	let repositoryLine = `- **Repository:** ${code(repository.name)} (root ${code(repository.root)}`;
	if (repository.vcs !== null) {
		repositoryLine += "; git";
		if (repository.vcs.branch !== null) {
			repositoryLine += ` branch ${code(repository.vcs.branch)}`;
		}
		repositoryLine += ` head ${code(repository.vcs.head)}`;
		if (repository.vcs.remote !== null) {
			repositoryLine += ` remote ${code(repository.vcs.remote)}`;
		}
	}
	repositoryLine += ")";
	lines.push(repositoryLine);

	lines.push(`- **Components:** ${manifest.components.length}`);
	if (system.languages.length > 0) {
		lines.push(
			`- **Languages:** ${system.languages
				.map((language) => `${code(language.name)} (${language.files} files)`)
				.join(", ")}`,
		);
	}
	if (system.runtimes !== undefined && system.runtimes.length > 0) {
		lines.push(
			`- **Runtimes:** ${system.runtimes.map(formatRuntime).join(", ")}`,
		);
	}
	if (system.packageManagers.length > 0) {
		lines.push(
			`- **Package managers:** ${system.packageManagers.map(code).join(", ")}`,
		);
	}
	if (system.buildSystems.length > 0) {
		lines.push(
			`- **Build systems:** ${system.buildSystems.map(code).join(", ")}`,
		);
	}
	if (system.frameworks.length > 0) {
		lines.push(
			`- **Frameworks:** ${system.frameworks.map(formatFramework).join(", ")}`,
		);
	}
	if (system.databases.length > 0) {
		lines.push(
			`- **Databases:** ${system.databases
				.map((database) => {
					const engine =
						database.engine === null ? "unknown" : code(database.engine);
					const orm = database.orm === null ? "unknown" : code(database.orm);
					return `${engine} (orm ${orm})`;
				})
				.join(", ")}`,
		);
	}
	if (manifest.generatedAt !== undefined) {
		lines.push(`- **Generated:** ${manifest.generatedAt}`);
	}

	return lines.join("\n");
}

function dependenciesBlock(component: Component): string[] {
	const lines: string[] = [];
	const runtime = component.dependencies.runtime;
	if (runtime.length > 0) {
		const shown = runtime.slice(0, TOP_RUNTIME_DEPENDENCIES);
		const hidden = runtime.length - shown.length;
		let line = `- **Runtime dependencies:** ${shown
			.map(formatDependency)
			.join(", ")}`;
		if (hidden > 0) {
			line += `; and ${hidden} more (see JSON)`;
		}
		lines.push(line);
	}
	if (component.dependencies.internal.length > 0) {
		lines.push(
			`- **Internal dependencies:** ${component.dependencies.internal
				.map(formatDependency)
				.join(", ")}`,
		);
	}
	if (component.dependencies.dev.length > 0) {
		lines.push(
			`- **Dev dependencies:** ${component.dependencies.dev.length} (see JSON)`,
		);
	}
	return lines;
}

function formatAirflowAsset(
	asset: AirflowProducedAsset | AirflowConsumedAsset,
): string {
	const identity = asset.uri ?? asset.name ?? asset.group ?? "anonymous asset";
	const details: string[] = [];
	if (asset.name !== null && asset.name !== identity) {
		details.push(`name ${code(asset.name)}`);
	}
	if (asset.group !== null && asset.group !== identity) {
		details.push(`group ${code(asset.group)}`);
	}
	return `${code(identity)}${details.length > 0 ? ` (${details.join(", ")})` : ""}`;
}

function airflowBlock(component: Component): string[] {
	const airflow = component.airflow;
	if (airflow === undefined) {
		return [];
	}
	const lines = [
		`- **Airflow:** DAGs: ${airflow.dags.length}; plugins: ${airflow.plugins.length}; connections: ${airflow.connections.length}`,
	];
	for (const dag of airflow.dags) {
		lines.push(
			`  - DAG ${code(dag.id)} — schedule ${formatOptional(dag.schedule)}, source ${code(dag.source)}, confidence ${code(dag.confidence)}`,
		);
		if (dag.tasks.length > 0) {
			lines.push(
				`    - **Tasks:** ${dag.tasks
					.map((task) => `${code(task.id)} (${code(task.operator)})`)
					.join(", ")}`,
			);
		}
		if (dag.taskGroups.length > 0) {
			lines.push(
				`    - **Task groups:** ${dag.taskGroups.map(code).join(", ")}`,
			);
		}
		for (const dependency of dag.dependencies) {
			lines.push(
				`    - **Dependency:** ${code(dependency.from)} → ${code(dependency.to)} — source ${code(dependency.source)}`,
			);
		}
		for (const asset of dag.producedAssets) {
			lines.push(
				`    - **Produces:** ${formatAirflowAsset(asset)} — tasks ${asset.tasks.map(code).join(", ")}, source ${code(asset.source)}`,
			);
		}
		for (const asset of dag.consumedAssets) {
			lines.push(
				`    - **Consumes:** ${formatAirflowAsset(asset)} — via ${code(asset.via)}, source ${code(asset.source)}`,
			);
		}
	}
	if (airflow.plugins.length > 0) {
		lines.push(
			`  - **Plugins:** ${airflow.plugins.map((plugin) => code(plugin.name)).join(", ")}`,
		);
	}
	if (airflow.connections.length > 0) {
		lines.push(
			`  - **Connections:** ${airflow.connections.map((connection) => code(connection.id)).join(", ")}`,
		);
	}
	return lines;
}

function componentBlock(component: Component): string {
	const lines: string[] = [
		`## Component: ${component.name} (${code(component.id)})`,
		"",
		`- **Kind:** ${code(component.kind)}`,
		`- **Ecosystem:** ${code(component.ecosystem)}`,
		`- **Language:** ${formatOptional(component.language)}`,
	];
	if (component.runtime !== undefined && component.runtime !== null) {
		lines.push(`- **Runtime:** ${formatRuntime(component.runtime)}`);
	}
	lines.push(`- **Path:** ${code(component.path)}`);

	if (component.entrypoints.length > 0) {
		lines.push(
			`- **Entrypoints:** ${component.entrypoints.map(code).join(", ")}`,
		);
	}
	if (component.frameworks.length > 0) {
		lines.push(
			`- **Frameworks:** ${component.frameworks.map(formatFramework).join(", ")}`,
		);
	}

	lines.push(`- **Routes:** ${component.routes.length}`);
	for (const route of component.routes) {
		lines.push(
			`  - ${code(`${route.method} ${route.path}`)} — source ${code(route.source)}, framework ${code(route.framework)}, confidence ${code(route.confidence)}`,
		);
	}

	lines.push(...airflowBlock(component));

	if (component.database !== null) {
		const database = component.database;
		const tableNames = database.tables.map((table) => table.name);
		let line = `- **Database:** engine ${formatOptional(database.engine)}, orm ${formatOptional(database.orm)}, migrations ${formatOptional(database.migrations)}, ${database.tables.length} tables`;
		if (tableNames.length > 0) {
			line += ` (${tableNames.map(code).join(", ")})`;
		}
		lines.push(line);
	}

	if (component.env.length > 0) {
		lines.push(
			`- **Environment:** ${component.env
				.map((envVar) =>
					envVar.sensitive
						? `${code(envVar.name)} (sensitive)`
						: code(envVar.name),
				)
				.join(", ")}`,
		);
	}

	const configParts: string[] = [];
	if (component.config.keys.length > 0) {
		configParts.push(`keys ${component.config.keys.map(code).join(", ")}`);
	}
	if (component.config.profiles.length > 0) {
		configParts.push(
			`profiles ${component.config.profiles.map(code).join(", ")}`,
		);
	}
	if (component.config.basePath !== null) {
		configParts.push(`base path ${code(component.config.basePath)}`);
	}
	if (configParts.length > 0) {
		lines.push(`- **Config:** ${configParts.join("; ")}`);
	}

	const scriptNames = Object.keys(component.scripts);
	if (scriptNames.length > 0) {
		lines.push(
			`- **Scripts:** ${scriptNames.map(code).join(", ")} (commands in JSON)`,
		);
	}

	const docPaths: string[] = [];
	if (component.docs.readme !== null) {
		docPaths.push(component.docs.readme);
	}
	for (const docFile of component.docs.files) {
		if (docFile !== component.docs.readme) {
			docPaths.push(docFile);
		}
	}
	if (docPaths.length > 0) {
		const shown = docPaths.slice(0, 10);
		let line = `- **Docs:** ${shown.map(code).join(", ")}`;
		if (docPaths.length > shown.length) {
			line += `; and ${docPaths.length - shown.length} more (see JSON)`;
		}
		lines.push(line);
	}

	lines.push(...dependenciesBlock(component));
	return lines.join("\n");
}

function graphBlock(manifest: Manifest): string {
	const lines: string[] = ["## Graph", ""];
	if (manifest.graph.edges.length === 0) {
		lines.push("No graph edges.");
		return lines.join("\n");
	}
	for (const edge of manifest.graph.edges) {
		lines.push(`- ${code(edge.from)} → ${code(edge.to)} (${code(edge.type)})`);
	}
	return lines.join("\n");
}

export const markdownRenderer: Renderer = {
	format: "markdown",
	extension: ".md",
	render(manifest: Manifest): string {
		const components = [...manifest.components].sort((left, right) =>
			compareStrings(left.id, right.id),
		);
		const title = manifest.system.name || manifest.system.id;
		const blocks: string[] = [`# ${title}`, systemBlock(manifest)];
		for (const component of components) {
			blocks.push(componentBlock(component));
		}
		blocks.push(graphBlock(manifest));
		return `${blocks.join("\n\n")}\n`;
	},
};
