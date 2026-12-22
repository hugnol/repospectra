import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.ts";
import { createFileIndex } from "../src/detect/files.ts";
import type { GitMetadata } from "../src/detect/git.ts";
import { buildManifest } from "../src/manifest/builder.ts";
import type {
	AirflowInfo,
	Component,
	Manifest,
} from "../src/manifest/schema.ts";
import {
	fixturesDir,
	makeTempDir,
	removeTempDir,
	writeFile,
} from "./support.ts";

const GENERATOR = { name: "repospectra", version: "0.1.0" };

async function fixtureContext(): Promise<{
	root: string;
	config: Awaited<ReturnType<typeof loadConfig>>;
	files: Awaited<ReturnType<typeof createFileIndex>>;
}> {
	const root = path.join(fixturesDir, "node-single");
	const config = await loadConfig({ scanRoot: root });
	const files = await createFileIndex({
		root,
		ignore: config.ignore,
		limits: config.limits,
	});
	return { root, config, files };
}

function syntheticComponent(): Component {
	return {
		id: "svc",
		name: "svc",
		path: "svc",
		kind: "application",
		ecosystem: "node",
		language: "typescript",
		entrypoints: ["src/b.ts", "src/a.ts", "src/a.ts"],
		scripts: { z: "z", a: "a" },
		dependencies: {
			runtime: [
				{ name: "zod", basis: "declared" },
				{ name: "hono", basis: "declared" },
			],
			dev: [],
			internal: [],
		},
		frameworks: [],
		env: [],
		config: {
			keys: ["b", "a", "a"],
			profiles: ["prod", "dev"],
			basePath: null,
		},
		routes: [
			{
				method: "POST",
				path: "/b",
				source: "b.ts",
				framework: "x",
				confidence: "high",
				basis: "declared",
			},
			{
				method: "GET",
				path: "/a",
				source: "a2.ts",
				framework: "x",
				confidence: "high",
				basis: "declared",
			},
			{
				method: "GET",
				path: "/a",
				source: "a.ts",
				framework: "x",
				confidence: "high",
				basis: "declared",
			},
		],
		database: {
			engine: "sqlite",
			orm: "drizzle",
			migrations: null,
			tables: [
				{ name: "z", basis: "heuristic" },
				{ name: "a", basis: "heuristic" },
			],
		},
		docs: { readme: null, files: [] },
	};
}

function airflowContribution(
	prefix: string,
	schedule: string | null,
): AirflowInfo {
	return {
		dags: [
			{
				id: "shared",
				source: `${prefix}.py:1`,
				schedule,
				tasks: [
					{
						id: `${prefix}_task`,
						operator: "PythonOperator",
						source: `${prefix}.py:2`,
					},
				],
				taskGroups: [`${prefix}_group`],
				dependencies: [],
				producedAssets: [
					{
						name: "shared_asset",
						uri: null,
						group: null,
						tasks: [`${prefix}_task`],
						source: `${prefix}.py:3`,
						basis: "heuristic",
						confidence: "medium",
					},
				],
				consumedAssets: [],
				basis: "heuristic",
				confidence: "medium",
			},
		],
		plugins: [
			{
				name: "SharedPlugin",
				source: `${prefix}.py:4`,
				basis: "heuristic",
				confidence: "medium",
			},
			...(prefix === "a"
				? [
						{
							name: "NodePlugin",
							source: "a.py:5",
							basis: "heuristic" as const,
							confidence: "medium" as const,
						},
					]
				: []),
		],
		connections: [
			{
				id: "warehouse",
				source: `${prefix}.py:6`,
				basis: "heuristic",
				confidence: "medium",
			},
			...(prefix === "a"
				? [
						{
							id: "archive",
							source: "a.py:7",
							basis: "heuristic" as const,
							confidence: "medium" as const,
						},
					]
				: []),
		],
	};
}

describe("manifest builder", () => {
	it("applies system.id precedence: config, git remote, root package, dir name", async () => {
		const { root, config, files } = await fixtureContext();
		const git: GitMetadata = {
			type: "git",
			remote: "github.com/owner/repo",
			head: "abc123",
			branch: "main",
		};

		const withRemote: Manifest = buildManifest({
			root,
			git,
			config,
			files,
			components: [],
			edges: [],
			systemHints: { rootPackageName: "@fixture/node-single" },
			generator: GENERATOR,
			generatedAt: "2026-12-17T00:00:00.000Z",
		});
		assert.equal(withRemote.system.id, "github.com/owner/repo");
		assert.deepEqual(withRemote.repository.vcs, git);
		assert.equal(withRemote.generatedAt, "2026-12-17T00:00:00.000Z");
		assert.deepEqual(
			withRemote.components.map((component) => component.id),
			["."],
		);
		assert.equal(withRemote.components[0]?.ecosystem, "unknown");

		const withConfig: Manifest = buildManifest({
			root,
			git,
			config: {
				...config,
				system: { id: "configured-id", name: "Configured" },
			},
			files,
			components: [],
			edges: [],
			systemHints: { rootPackageName: "@fixture/node-single" },
			generator: GENERATOR,
		});
		assert.equal(withConfig.system.id, "configured-id");
		assert.equal(withConfig.system.name, "Configured");

		const withoutGit: Manifest = buildManifest({
			root,
			git: null,
			config,
			files,
			components: [],
			edges: [],
			systemHints: { rootPackageName: "@fixture/node-single" },
			generator: GENERATOR,
		});
		assert.equal(withoutGit.system.id, "@fixture/node-single");
		assert.equal(withoutGit.repository.vcs, null);

		const withDirName: Manifest = buildManifest({
			root,
			git: null,
			config,
			files,
			components: [],
			edges: [],
			generator: GENERATOR,
		});
		assert.equal(withDirName.system.id, path.basename(root));
		assert.equal(withDirName.system.name, path.basename(root));
	});

	it("applies config description precedence, redaction, and capping", async () => {
		const { root, config, files } = await fixtureContext();
		const longDescription = `Owner owner@example.com at /home/owner/app. ${"Inventory ".repeat(40)}`;
		const manifest: Manifest = buildManifest({
			root,
			git: null,
			config: {
				...config,
				system: {
					id: "predefined-id",
					name: "Predefined Name",
					description: longDescription,
				},
			},
			files,
			components: [],
			edges: [],
			systemHints: {
				rootPackageName: "@fixture/node-single",
				description: "README-derived description",
			},
			generator: GENERATOR,
		});

		assert.equal(manifest.system.id, "predefined-id");
		assert.equal(manifest.system.name, "Predefined Name");
		const description = manifest.system.description;
		assert.ok(description !== null);
		assert.ok(description.length <= 280);
		assert.equal(description.endsWith("…"), true);
		assert.match(description, /<email>/);
		assert.match(description, /~\/app/);
		assert.equal(description.includes("owner@example.com"), false);
		assert.equal(description.includes("/home/owner"), false);
		assert.equal(description.includes("README-derived description"), false);

		const short: Manifest = buildManifest({
			root,
			git: null,
			config: {
				...config,
				system: { description: "Predefined description" },
			},
			files,
			components: [],
			edges: [],
			generator: GENERATOR,
		});
		assert.equal(short.system.description, "Predefined description");
	});

	it("sorts and dedupes component arrays and drops dangling edges", async () => {
		const { root, config, files } = await fixtureContext();
		const manifest = buildManifest({
			root,
			git: null,
			config,
			files,
			components: [syntheticComponent()],
			edges: [{ from: "svc", to: "missing", type: "workspace" }],
			generator: GENERATOR,
		});

		const svc = manifest.components.find((component) => component.id === "svc");
		assert.ok(svc);
		assert.deepEqual(svc.entrypoints, ["src/a.ts", "src/b.ts"]);
		assert.deepEqual(Object.keys(svc.scripts), ["a", "z"]);
		assert.deepEqual(
			svc.dependencies.runtime.map((dependency) => dependency.name),
			["hono", "zod"],
		);
		assert.deepEqual(svc.config.keys, ["a", "b"]);
		assert.deepEqual(svc.config.profiles, ["dev", "prod"]);
		assert.deepEqual(
			svc.routes.map(
				(route) => `${route.method} ${route.path} ${route.source}`,
			),
			["GET /a a.ts", "GET /a a2.ts", "POST /b b.ts"],
		);
		assert.deepEqual(
			svc.database?.tables.map((table) => table.name),
			["a", "z"],
		);
		assert.deepEqual(manifest.system.databases, [
			{ engine: "sqlite", orm: "drizzle" },
		]);
		assert.deepEqual(manifest.graph.edges, []);
	});

	it("normalizes env precedence, table duplicates, and docs files", async () => {
		const { root, config, files } = await fixtureContext();
		const component = syntheticComponent();
		component.env = [
			{
				name: "PORT",
				source: "z/.env.example",
				sensitive: false,
				basis: "declared",
			},
			{
				name: "PORT",
				source: "a.ts:1",
				sensitive: false,
				basis: "heuristic",
				confidence: "medium",
			},
			{
				name: "API_TOKEN",
				source: "b.ts:1",
				sensitive: true,
				basis: "heuristic",
				confidence: "low",
			},
			{
				name: "API_TOKEN",
				source: "a.ts:2",
				sensitive: true,
				basis: "heuristic",
				confidence: "medium",
			},
		];
		component.docs = {
			readme: "README.md",
			files: ["docs/b.md", "README.md", "docs/a.md", "README.md"],
		};
		assert.ok(component.database);
		component.database.tables = [
			{ name: "users", source: "z.sql", basis: "heuristic" },
			{ name: "users", source: "a.sql", basis: "declared" },
			{ name: "audit", source: "m.sql", basis: "heuristic" },
		];

		const manifest = buildManifest({
			root,
			git: null,
			config,
			files,
			components: [component],
			edges: [],
			generator: GENERATOR,
		});
		const svc = manifest.components.find((item) => item.id === "svc");
		assert.ok(svc);
		assert.deepEqual(svc.env, [
			{
				name: "API_TOKEN",
				source: "a.ts:2",
				sensitive: true,
				basis: "heuristic",
				confidence: "medium",
			},
			{
				name: "PORT",
				source: "z/.env.example",
				sensitive: false,
				basis: "declared",
			},
		]);
		assert.deepEqual(svc.docs, {
			readme: "README.md",
			files: ["README.md", "docs/a.md", "docs/b.md"],
		});
		assert.deepEqual(svc.database?.tables, [
			{ name: "audit", source: "m.sql", basis: "heuristic" },
			{ name: "users", source: "a.sql", basis: "declared" },
		]);
	});

	it("merges duplicate component ids and picks the dominant source ecosystem", async () => {
		const root = await makeTempDir("repospectra-builder-polyglot-");
		try {
			await writeFile(root, "README.md", "# Polyglot\n");
			await writeFile(root, "app/main.py", "print('x')\n");
			await writeFile(root, "app/model.py", "class M: pass\n");
			await writeFile(root, "web/index.js", "console.log('x')\n");
			const config = await loadConfig({ scanRoot: root });
			const files = await createFileIndex({
				root,
				ignore: config.ignore,
				limits: config.limits,
			});
			const python: Component = {
				...syntheticComponent(),
				id: ".",
				path: ".",
				name: "poly-python",
				kind: "library",
				ecosystem: "python",
				language: "python",
				entrypoints: ["app/main.py"],
				scripts: {},
				dependencies: {
					runtime: [{ name: "django", basis: "declared" }],
					dev: [],
					internal: [],
				},
				frameworks: [],
				env: [
					{
						name: "PYTHON_ONLY",
						source: ".env.example",
						sensitive: false,
						basis: "declared",
					},
				],
				config: { keys: [], profiles: [], basePath: null },
				routes: [],
				database: null,
				docs: { readme: "README.md", files: ["README.md"] },
				airflow: airflowContribution("z", null),
			};
			const node: Component = {
				...syntheticComponent(),
				id: ".",
				path: ".",
				name: "poly-node",
				kind: "unknown",
				ecosystem: "node",
				language: "javascript",
				entrypoints: ["web/index.js"],
				scripts: { test: "node --test" },
				dependencies: {
					runtime: [],
					dev: [{ name: "grunt", basis: "declared" }],
					internal: [],
				},
				frameworks: [],
				env: [
					{
						name: "NODE_ONLY",
						source: "web/index.js:1",
						sensitive: false,
						basis: "heuristic",
						confidence: "medium",
					},
				],
				config: { keys: ["cfg.key"], profiles: [], basePath: null },
				routes: [],
				database: {
					engine: "sqlite",
					orm: "drizzle",
					migrations: null,
					tables: [{ name: "users", source: "db.js", basis: "heuristic" }],
				},
				docs: { readme: null, files: ["README.md"] },
				airflow: airflowContribution("a", "@daily"),
			};

			const manifest = buildManifest({
				root,
				git: null,
				config,
				files,
				components: [node, python],
				edges: [],
				generator: GENERATOR,
			});

			assert.equal(manifest.components.length, 1);
			const merged = manifest.components[0];
			assert.ok(merged);
			assert.equal(merged.ecosystem, "python");
			assert.equal(merged.name, "poly-python");
			assert.equal(merged.language, "python");
			assert.equal(merged.kind, "library");
			assert.deepEqual(merged.entrypoints, ["app/main.py", "web/index.js"]);
			assert.deepEqual(merged.scripts, { test: "node --test" });
			assert.deepEqual(
				merged.dependencies.runtime.map((item) => item.name),
				["django"],
			);
			assert.deepEqual(
				merged.dependencies.dev.map((item) => item.name),
				["grunt"],
			);
			assert.deepEqual(
				merged.env.map((item) => item.name),
				["NODE_ONLY", "PYTHON_ONLY"],
			);
			assert.deepEqual(merged.config.keys, ["cfg.key"]);
			assert.deepEqual(merged.database, {
				engine: "sqlite",
				orm: "drizzle",
				migrations: null,
				tables: [{ name: "users", source: "db.js", basis: "heuristic" }],
			});
			assert.deepEqual(merged.docs, {
				readme: "README.md",
				files: ["README.md"],
			});
			assert.equal(merged.airflow?.dags.length, 1);
			assert.deepEqual(merged.airflow?.dags[0]?.source, "a.py:1");
			assert.deepEqual(merged.airflow?.dags[0]?.schedule, "@daily");
			assert.deepEqual(
				merged.airflow?.dags[0]?.tasks.map((task) => task.id),
				["a_task", "z_task"],
			);
			assert.deepEqual(merged.airflow?.dags[0]?.taskGroups, [
				"a_group",
				"z_group",
			]);
			assert.deepEqual(merged.airflow?.dags[0]?.producedAssets[0]?.tasks, [
				"a_task",
				"z_task",
			]);
			assert.deepEqual(
				merged.airflow?.plugins.map((plugin) => plugin.name),
				["NodePlugin", "SharedPlugin"],
			);
			assert.deepEqual(
				merged.airflow?.connections.map((connection) => connection.id),
				["archive", "warehouse"],
			);
		} finally {
			await removeTempDir(root);
		}
	});

	it("rejects absolute paths in components", async () => {
		const { root, config, files } = await fixtureContext();
		const component = syntheticComponent();
		component.path = "/absolute/path";
		assert.throws(
			() =>
				buildManifest({
					root,
					git: null,
					config,
					files,
					components: [component],
					edges: [],
					generator: GENERATOR,
				}),
			/absolute path/,
		);
	});
});
