import { isAbsolutePath } from "../util/paths.ts";
import { type Manifest, ManifestSchema } from "./schema.ts";

/**
 * Structural + referential manifest validation.
 *
 * `validateManifest` parses with the strict zod schema, then checks
 * referential integrity (duplicate component ids, graph edges that point at
 * missing components) and rejects absolute path-like fields. It throws a
 * `ManifestValidationError` carrying structured issues; the CLI formats them
 * for stderr and exits 2.
 */

export interface ManifestValidationIssue {
	path: string;
	message: string;
}

export class ManifestValidationError extends Error {
	readonly issues: ManifestValidationIssue[];

	constructor(issues: readonly ManifestValidationIssue[]) {
		super(`Invalid manifest: ${issues.length} issue(s)`);
		this.name = "ManifestValidationError";
		this.issues = [...issues];
	}
}

function issue(path: string, message: string): ManifestValidationIssue {
	return { path, message };
}

function assertRelative(
	value: string | null | undefined,
	path: string,
	issues: ManifestValidationIssue[],
): void {
	if (typeof value === "string" && isAbsolutePath(value)) {
		issues.push(issue(path, `absolute path is not allowed: ${value}`));
	}
}

function collectIntegrityIssues(manifest: Manifest): ManifestValidationIssue[] {
	const issues: ManifestValidationIssue[] = [];
	const ids = new Set<string>();
	const duplicates = new Set<string>();

	for (const component of manifest.components) {
		if (ids.has(component.id)) {
			duplicates.add(component.id);
		}
		ids.add(component.id);
	}
	for (const id of [...duplicates].sort()) {
		issues.push(issue("components", `duplicate component id "${id}"`));
	}

	manifest.graph.edges.forEach((edge, index) => {
		if (!ids.has(edge.from)) {
			issues.push(
				issue(
					`graph.edges[${index}].from`,
					`dangling edge: no component with id "${edge.from}"`,
				),
			);
		}
		if (!ids.has(edge.to)) {
			issues.push(
				issue(
					`graph.edges[${index}].to`,
					`dangling edge: no component with id "${edge.to}"`,
				),
			);
		}
	});

	assertRelative(manifest.repository.root, "repository.root", issues);
	manifest.components.forEach((component, componentIndex) => {
		const prefix = `components[${componentIndex}]`;
		assertRelative(component.id, `${prefix}.id`, issues);
		assertRelative(component.path, `${prefix}.path`, issues);
		assertRelative(component.docs.readme, `${prefix}.docs.readme`, issues);
		component.entrypoints.forEach((entrypoint, index) => {
			assertRelative(entrypoint, `${prefix}.entrypoints[${index}]`, issues);
		});
		component.docs.files.forEach((docFile, index) => {
			assertRelative(docFile, `${prefix}.docs.files[${index}]`, issues);
		});
		component.env.forEach((envVar, index) => {
			assertRelative(envVar.source, `${prefix}.env[${index}].source`, issues);
		});
		component.routes.forEach((route, index) => {
			assertRelative(route.source, `${prefix}.routes[${index}].source`, issues);
		});
		if (component.database !== null) {
			component.database.tables.forEach((table, index) => {
				assertRelative(
					table.source,
					`${prefix}.database.tables[${index}].source`,
					issues,
				);
			});
		}
		component.airflow?.dags.forEach((dag, dagIndex) => {
			const dagPrefix = `${prefix}.airflow.dags[${dagIndex}]`;
			assertRelative(dag.source, `${dagPrefix}.source`, issues);
			dag.tasks.forEach((task, index) => {
				assertRelative(
					task.source,
					`${dagPrefix}.tasks[${index}].source`,
					issues,
				);
			});
			dag.dependencies.forEach((dependency, index) => {
				assertRelative(
					dependency.source,
					`${dagPrefix}.dependencies[${index}].source`,
					issues,
				);
			});
			dag.producedAssets.forEach((asset, index) => {
				assertRelative(
					asset.source,
					`${dagPrefix}.producedAssets[${index}].source`,
					issues,
				);
			});
			dag.consumedAssets.forEach((asset, index) => {
				assertRelative(
					asset.source,
					`${dagPrefix}.consumedAssets[${index}].source`,
					issues,
				);
			});
		});
		component.airflow?.plugins.forEach((plugin, index) => {
			assertRelative(
				plugin.source,
				`${prefix}.airflow.plugins[${index}].source`,
				issues,
			);
		});
		component.airflow?.connections.forEach((connection, index) => {
			assertRelative(
				connection.source,
				`${prefix}.airflow.connections[${index}].source`,
				issues,
			);
		});
	});

	return issues;
}

export function validateManifest(value: unknown): Manifest {
	const result = ManifestSchema.safeParse(value);
	if (!result.success) {
		throw new ManifestValidationError(
			result.error.issues.map((zodIssue) =>
				issue(
					zodIssue.path.length > 0 ? zodIssue.path.join(".") : "(root)",
					zodIssue.message,
				),
			),
		);
	}

	const issues = collectIntegrityIssues(result.data);
	if (issues.length > 0) {
		throw new ManifestValidationError(issues);
	}
	return result.data;
}
