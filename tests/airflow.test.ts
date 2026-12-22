import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import type {
	AirflowDag,
	Component,
	Manifest,
} from "../src/manifest/schema.ts";
import { validateManifest } from "../src/manifest/validate.ts";
import {
	fixturesDir,
	makeTempDir,
	removeTempDir,
	runCli,
	writeFile,
} from "./support.ts";

const AIRFLOW_FIXTURE = path.join(fixturesDir, "airflow-dags");

async function scanJson(
	root: string,
	extraArgs: readonly string[] = [],
): Promise<{ manifest: Manifest; raw: string; stderr: string }> {
	const result = await runCli([
		"scan",
		root,
		"--format",
		"json",
		"--stdout",
		...extraArgs,
	]);
	assert.equal(result.code, 0, result.stderr);
	const manifest = validateManifest(JSON.parse(result.stdout));
	return { manifest, raw: result.stdout, stderr: result.stderr };
}

function rootComponent(manifest: Manifest): Component {
	const component = manifest.components.find((item) => item.id === ".");
	assert.ok(component);
	return component;
}

function dag(component: Component, id: string): AirflowDag {
	const found = component.airflow?.dags.find((item) => item.id === id);
	assert.ok(found, `missing DAG ${id}`);
	return found;
}

describe("Airflow Python sub-detector", () => {
	it("extracts DAGs, tasks, assets, plugins, and connections deterministically", async () => {
		const first = await scanJson(AIRFLOW_FIXTURE);
		const second = await scanJson(AIRFLOW_FIXTURE);
		assert.equal(first.raw, second.raw);
		assert.equal(first.stderr, "");
		const { manifest, raw } = first;
		const component = rootComponent(manifest);
		assert.deepEqual(component.entrypoints, [
			"dags/classic_pipeline.py",
			"dags/custom_and_groups.py",
			"dags/taskflow_pipeline.py",
			"src/dags/asset_pipeline.py",
		]);
		assert.deepEqual(
			component.frameworks.map((framework) => framework.name),
			["apache-airflow", "apache-airflow-providers-amazon"],
		);
		assert.deepEqual(
			component.airflow?.dags.map((item) => item.id),
			[
				"branching_flow",
				"classic_orders",
				"dynamic_schedule",
				"grouped_orders",
				"mapped_orders",
				"modeled_orders",
				"seed_orders",
				"standalone_orders",
				"taskflow_orders",
			],
		);
		assert.deepEqual(manifest.graph.edges, []);
		for (const sentinel of [
			"query-sentinel",
			"private-fragment",
			"not-a-real-password",
			"AKIA1234567890ABCDEF",
			"{{ ds }}",
			"alice",
			"test_only_dag",
			"docs_only_dag",
		]) {
			assert.equal(raw.includes(sentinel), false, sentinel);
		}

		const classic = dag(component, "classic_orders");
		assert.equal(classic.schedule, "@daily");
		assert.equal(classic.basis, "heuristic");
		assert.equal(classic.confidence, "medium");
		assert.deepEqual(
			classic.tasks.map((task) => [task.id, task.operator]),
			[
				["computed_outlets", "PythonOperator"],
				["dynamic_outlets", "PythonOperator"],
				["external_outlets", "PythonOperator"],
				["extract", "PythonOperator"],
				["load_orders", "PythonOperator"],
				["wait_for_orders", "S3KeySensor"],
			],
		);
		assert.deepEqual(
			classic.dependencies.map((dependency) => [
				dependency.from,
				dependency.to,
			]),
			[
				["external_outlets", "computed_outlets"],
				["extract", "wait_for_orders"],
				["load_orders", "computed_outlets"],
				["wait_for_orders", "dynamic_outlets"],
				["wait_for_orders", "load_orders"],
			],
		);
		assert.equal(classic.producedAssets.length, 1);
		assert.deepEqual(classic.producedAssets[0], {
			name: "orders",
			uri: "s3://warehouse/[REDACTED]/orders.csv",
			group: "sales",
			tasks: ["extract", "load_orders"],
			source: "dags/classic_pipeline.py:9",
			basis: "heuristic",
			confidence: "medium",
		});
		assert.deepEqual(
			classic.consumedAssets.map((asset) => [asset.uri, asset.via]),
			[["s3://incoming/orders.csv", "inlet"]],
		);

		const dynamic = dag(component, "dynamic_schedule");
		assert.equal(dynamic.schedule, null);
		assert.deepEqual(dynamic.tasks, []);
		assert.deepEqual(dynamic.producedAssets, []);

		const taskflow = dag(component, "taskflow_orders");
		assert.equal(taskflow.schedule, null);
		assert.deepEqual(
			taskflow.tasks.map((task) => [task.id, task.operator]),
			[
				["clean", "@task"],
				["enrich", "@task"],
				["ingest", "@task"],
				["publish", "@task"],
			],
		);
		assert.deepEqual(taskflow.taskGroups, ["prepare_group"]);
		assert.deepEqual(
			taskflow.dependencies.map((dependency) => [
				dependency.from,
				dependency.to,
			]),
			[
				["clean", "enrich"],
				["ingest", "publish"],
			],
		);
		const curated = taskflow.producedAssets.find(
			(asset) => asset.name === "curated_orders",
		);
		assert.ok(curated);
		assert.deepEqual(curated.tasks, ["enrich", "publish"]);
		assert.deepEqual(
			taskflow.consumedAssets.map((asset) => [
				asset.name,
				asset.uri,
				asset.via,
			]),
			[
				[null, "s3://landing/upstream.csv", "inlet"],
				["curated_orders", "s3://warehouse/curated", "schedule"],
				["daily-orders", null, "schedule"],
				["legacy-orders", null, "schedule"],
			],
		);

		const grouped = dag(component, "grouped_orders");
		assert.deepEqual(
			grouped.tasks.map((task) => [task.id, task.operator]),
			[
				["finish", "VendorOperator"],
				["first", "@task"],
				["second", "@task"],
				["start", "VendorOperator"],
			],
		);
		assert.deepEqual(grouped.taskGroups, ["transform"]);
		assert.deepEqual(
			grouped.dependencies.map((dependency) => [
				dependency.from,
				dependency.to,
			]),
			[
				["first", "finish"],
				["first", "second"],
				["second", "finish"],
				["start", "first"],
				["start", "second"],
			],
		);

		const branching = dag(component, "branching_flow");
		assert.deepEqual(
			branching.tasks.map((task) => [task.id, task.operator]),
			[
				["choose", "@task"],
				["left", "@task"],
			],
		);
		assert.deepEqual(
			branching.dependencies.map((dependency) => [
				dependency.from,
				dependency.to,
			]),
			[["choose", "left"]],
		);

		const mapped = dag(component, "mapped_orders");
		assert.deepEqual(
			mapped.tasks.map((task) => [task.id, task.operator]),
			[
				["mapped", "VendorOperator"],
				["produce", "@task"],
			],
		);
		assert.deepEqual(
			mapped.dependencies.map((dependency) => [dependency.from, dependency.to]),
			[["produce", "mapped"]],
		);

		const standalone = dag(component, "standalone_orders");
		assert.deepEqual(
			standalone.tasks.map((task) => [task.id, task.operator]),
			[["only", "VendorOperator"]],
		);

		const seed = dag(component, "seed_orders");
		assert.deepEqual(
			seed.tasks.map((task) => [task.id, task.operator]),
			[["seed_orders", "@asset"]],
		);
		assert.deepEqual(seed.producedAssets[0]?.name, "seed_orders");
		assert.equal(seed.producedAssets[0]?.uri, null);
		const modeled = dag(component, "modeled_orders");
		assert.deepEqual(
			modeled.consumedAssets.map((asset) => [asset.name, asset.uri, asset.via]),
			[
				[null, "s3://landing/model-input", "schedule"],
				["seed_orders", null, "schedule"],
			],
		);
		assert.deepEqual(component.airflow?.plugins, [
			{
				name: "RepoPlugin",
				source: "plugins/repo_plugin.py:7",
				basis: "heuristic",
				confidence: "medium",
			},
		]);
		assert.deepEqual(
			component.airflow?.connections.map((connection) => connection.id),
			["archive", "warehouse"],
		);
	});

	it("requires python and airflow flags and follows Python stack selection", async () => {
		const root = await makeTempDir("repospectra-airflow-flags-");
		try {
			await writeFile(
				root,
				"pyproject.toml",
				`[project]
name = "airflow-flags"
version = "1.0.0"
dependencies = ["apache-airflow>=2.9"]
`,
			);
			await writeFile(
				root,
				"dags/pipeline.py",
				`from airflow import DAG
from airflow.operators.empty import EmptyOperator

with DAG("flagged_dag", schedule="@once") as dag:
    first = EmptyOperator(task_id="first")
`,
			);
			await writeFile(
				root,
				"repospectra.config.json",
				JSON.stringify({
					detectors: {
						airflow: false,
						routes: false,
						database: false,
						config: false,
					},
				}),
			);
			const disabled = rootComponent((await scanJson(root)).manifest);
			assert.equal(disabled.airflow, undefined);
			assert.deepEqual(disabled.frameworks, []);
			assert.equal(disabled.dependencies.runtime[0]?.name, "apache-airflow");

			await writeFile(
				root,
				"repospectra.config.json",
				JSON.stringify({
					detectors: {
						airflow: true,
						routes: false,
						database: false,
						config: false,
					},
				}),
			);
			const enabled = rootComponent((await scanJson(root)).manifest);
			assert.equal(enabled.airflow?.dags[0]?.id, "flagged_dag");

			await writeFile(
				root,
				"repospectra.config.json",
				JSON.stringify({ detectors: { python: false, airflow: true } }),
			);
			const pythonDisabled = rootComponent((await scanJson(root)).manifest);
			assert.equal(pythonDisabled.ecosystem, "unknown");
			assert.equal(pythonDisabled.airflow, undefined);

			await writeFile(
				root,
				"repospectra.config.json",
				JSON.stringify({ detectors: { airflow: false } }),
			);
			const pythonStack = rootComponent(
				(await scanJson(root, ["--stack", "python"])).manifest,
			);
			assert.equal(pythonStack.airflow?.dags[0]?.id, "flagged_dag");
			const nodeStack = rootComponent(
				(await scanJson(root, ["--stack", "node"])).manifest,
			);
			assert.equal(nodeStack.ecosystem, "unknown");
			assert.equal(nodeStack.airflow, undefined);
		} finally {
			await removeTempDir(root);
		}
	});

	it("adds a heuristic Airflow framework when DAGs have no declared dependency", async () => {
		const root = await makeTempDir("repospectra-airflow-framework-");
		try {
			await writeFile(
				root,
				"dags/pipeline.py",
				`from airflow.sdk import DAG
from airflow.providers.standard.operators.empty import EmptyOperator

with DAG("framework_dag", schedule="@daily") as dag:
    EmptyOperator(task_id="only_task")
`,
			);
			const component = rootComponent((await scanJson(root)).manifest);
			assert.deepEqual(component.frameworks, [
				{
					name: "apache-airflow",
					version: null,
					basis: "heuristic",
				},
			]);
			assert.deepEqual(
				component.airflow?.dags.map((item) => item.id),
				["framework_dag"],
			);
		} finally {
			await removeTempDir(root);
		}
	});

	it("keeps medium Airflow facts in strict mode and validates source paths", async () => {
		const { manifest } = await scanJson(AIRFLOW_FIXTURE, ["--strict"]);
		assert.equal(rootComponent(manifest).airflow?.dags.length, 9);
		const invalid = structuredClone(manifest);
		const sourceDag = rootComponent(invalid).airflow?.dags[0];
		assert.ok(sourceDag);
		sourceDag.source = "/tmp/absolute.py:1";
		assert.throws(
			() => validateManifest(invalid),
			(error: unknown) => {
				assert.ok(error instanceof Error);
				const issues = (
					error as Error & { issues?: Array<{ message: string }> }
				).issues;
				assert.match(
					issues?.map((issue) => issue.message).join("\n") ?? "",
					/absolute path is not allowed/,
				);
				return true;
			},
		);
	});
});
