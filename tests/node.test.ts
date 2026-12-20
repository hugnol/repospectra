import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.ts";
import { nodeDetector } from "../src/detect/ecosystems/node/index.ts";
import { createFileIndex, type FileIndex } from "../src/detect/files.ts";
import type { DetectorContext } from "../src/detect/registry.ts";
import { buildManifest } from "../src/manifest/builder.ts";
import type { Manifest } from "../src/manifest/schema.ts";
import { jsonRenderer } from "../src/render/json.ts";
import { isAbsolutePath } from "../src/util/paths.ts";
import {
	allDetectors,
	fixturesDir,
	makeTempDir,
	removeTempDir,
	runCli,
	writeFile,
} from "./support.ts";

function createContext(
	root: string,
	files: FileIndex,
	warnings: string[],
): DetectorContext {
	return {
		root,
		files,
		git: { getMetadata: async () => null },
		read: (relativePath: string) => files.readText(relativePath),
		readJson: <T = unknown>(relativePath: string) =>
			files.readJson<T>(relativePath),
		warn: (text: string) => {
			warnings.push(text);
		},
		redact: (value: string) => value,
		limits: { maxFiles: 20000, maxFileBytes: 1048576 },
		detectors: { ...allDetectors },
	};
}

async function buildManifestFromRoot(root: string): Promise<{
	manifest: Manifest;
	warnings: string[];
}> {
	const config = await loadConfig({ scanRoot: root });
	const files = await createFileIndex({
		root,
		ignore: config.ignore,
		limits: config.limits,
	});
	const warnings: string[] = [];
	const context = createContext(root, files, warnings);
	const result = await nodeDetector.detect(context);
	const manifest = buildManifest({
		root,
		git: null,
		config,
		files,
		components: result.components,
		edges: result.edges,
		systemHints: result.system,
		generator: { name: "repospectra", version: "0.1.0" },
	});
	return { manifest, warnings };
}

function assertNoAbsolutePaths(value: unknown): void {
	if (typeof value === "string") {
		assert.equal(isAbsolutePath(value), false, `absolute path: ${value}`);
		return;
	}
	if (Array.isArray(value)) {
		for (const item of value) {
			assertNoAbsolutePaths(item);
		}
		return;
	}
	if (typeof value === "object" && value !== null) {
		for (const item of Object.values(value)) {
			assertNoAbsolutePaths(item);
		}
	}
}

describe("node detector", () => {
	it("detects a single package with declared dependencies", async () => {
		const root = path.join(fixturesDir, "node-single");
		const { manifest } = await buildManifestFromRoot(root);

		assert.deepEqual(
			manifest.components.map((component) => component.id),
			["."],
		);
		const component = manifest.components[0];
		assert.ok(component);
		assert.equal(component.name, "@fixture/node-single");
		assert.equal(component.path, ".");
		assert.equal(component.kind, "library");
		assert.equal(component.ecosystem, "node");
		assert.equal(component.language, "typescript");
		assert.deepEqual(component.entrypoints, ["src/index.ts"]);
		assert.deepEqual(component.scripts, {
			build: "tsc",
			test: "node --test",
		});
		assert.deepEqual(component.dependencies.runtime, [
			{
				name: "zod",
				specifier: "^4.0.0",
				resolved: null,
				scope: "runtime",
				managed: false,
				basis: "declared",
			},
		]);
		assert.deepEqual(component.dependencies.dev, [
			{
				name: "typescript",
				specifier: "^7.0.0",
				resolved: null,
				scope: "dev",
				managed: false,
				basis: "declared",
			},
		]);
		assert.deepEqual(component.dependencies.internal, []);
		assert.deepEqual(component.frameworks, []);
		assert.deepEqual(component.env, []);
		assert.deepEqual(component.routes, []);
		assert.equal(component.database, null);
		assert.deepEqual(component.docs, { readme: null, files: [] });

		assert.equal(manifest.system.id, "@fixture/node-single");
		assert.equal(manifest.system.name, "@fixture/node-single");
		assert.equal(manifest.system.description, null);
		assert.deepEqual(manifest.system.languages, [
			{ name: "typescript", files: 1 },
		]);
		assert.deepEqual(manifest.system.packageManagers, []);
		assert.deepEqual(manifest.system.buildSystems, []);
		assert.deepEqual(manifest.graph.edges, []);
		assert.equal(manifest.generatedAt, undefined);
		assertNoAbsolutePaths(manifest);
	});

	it("detects a pnpm monorepo with catalogs, internal deps, and edges", async () => {
		const root = path.join(fixturesDir, "node-pnpm-monorepo");
		const { manifest, warnings } = await buildManifestFromRoot(root);

		assert.deepEqual(warnings, []);
		assert.deepEqual(
			manifest.components.map((component) => component.id),
			[".", "apps/server", "packages/config", "packages/db"],
		);

		const rootComponent = manifest.components.find(
			(component) => component.id === ".",
		);
		const server = manifest.components.find(
			(component) => component.id === "apps/server",
		);
		const config = manifest.components.find(
			(component) => component.id === "packages/config",
		);
		const db = manifest.components.find(
			(component) => component.id === "packages/db",
		);
		assert.ok(rootComponent);
		assert.ok(server);
		assert.ok(config);
		assert.ok(db);

		assert.equal(rootComponent.kind, "workspace-root");
		assert.equal(rootComponent.name, "@fixture/monorepo");
		assert.equal(server.kind, "application");
		assert.equal(server.language, "typescript");
		assert.deepEqual(server.scripts, {
			dev: "tsx watch src/index.ts",
			start: "node src/index.ts",
		});
		assert.deepEqual(
			server.dependencies.runtime.map((dependency) => [
				dependency.name,
				dependency.specifier,
				dependency.scope,
			]),
			[
				["hono", "^5.0.0", "runtime"],
				["zod", "^4.0.0", "runtime"],
			],
		);
		assert.deepEqual(server.dependencies.dev, [
			{
				name: "vitest",
				specifier: "^3.0.0",
				resolved: null,
				scope: "dev",
				managed: false,
				basis: "declared",
			},
		]);
		assert.deepEqual(server.dependencies.internal, [
			{
				name: "@fixture/db",
				specifier: "workspace:*",
				basis: "declared",
			},
		]);

		assert.equal(config.kind, "library");
		assert.equal(db.kind, "library");
		assert.equal(db.language, "typescript");
		assert.deepEqual(db.entrypoints, [
			"dist/index.d.ts",
			"dist/index.js",
			"src/index.ts",
		]);

		assert.deepEqual(manifest.graph.edges, [
			{ from: "apps/server", to: "packages/db", type: "workspace" },
		]);

		assert.equal(manifest.system.id, "@fixture/monorepo");
		assert.equal(manifest.system.name, "@fixture/monorepo");
		assert.deepEqual(manifest.system.languages, [
			{ name: "typescript", files: 3 },
		]);
		assert.deepEqual(manifest.system.packageManagers, ["pnpm@12.29.0"]);
		assert.deepEqual(manifest.system.buildSystems, ["turbo"]);
		assert.deepEqual(manifest.system.frameworks, [
			{ name: "hono", version: "^5.0.0", basis: "declared" },
			{ name: "vitest", version: "^3.0.0", basis: "declared" },
		]);
		assert.deepEqual(manifest.system.databases, []);
		assertNoAbsolutePaths(manifest);
	});

	it("renders byte-identical JSON on repeated builds", async () => {
		const root = path.join(fixturesDir, "node-pnpm-monorepo");
		const first = await buildManifestFromRoot(root);
		const second = await buildManifestFromRoot(root);
		assert.equal(
			jsonRenderer.render(first.manifest),
			jsonRenderer.render(second.manifest),
		);
	});

	it("fails on a malformed root package.json", async () => {
		const root = await makeTempDir("repospectra-malformed-");
		try {
			await writeFile(root, "package.json", "{");
			const files = await createFileIndex({ root });
			const context = createContext(root, files, []);
			await assert.rejects(
				() => nodeDetector.detect(context),
				/Malformed package\.json/,
			);
		} finally {
			await removeTempDir(root);
		}
	});

	it("synthesizes a workspace root when root package.json is missing", async () => {
		const root = await makeTempDir("repospectra-rootless-");
		try {
			await writeFile(
				root,
				"pnpm-workspace.yaml",
				'packages:\n  - "packages/*"\n',
			);
			await writeFile(
				root,
				"packages/app/package.json",
				JSON.stringify({ name: "@fixture/app", main: "src/index.ts" }),
			);
			await writeFile(
				root,
				"packages/app/src/index.ts",
				"export const a = 1;\n",
			);

			const { manifest, warnings } = await buildManifestFromRoot(root);
			assert.deepEqual(warnings, []);
			assert.deepEqual(
				manifest.components.map((component) => component.id),
				[".", "packages/app"],
			);
			const rootComponent = manifest.components[0];
			assert.ok(rootComponent);
			assert.equal(rootComponent.kind, "workspace-root");
			assert.equal(rootComponent.ecosystem, "node");
			assert.equal(rootComponent.name, path.basename(root));
			assert.equal(manifest.system.id, path.basename(root));
			assert.equal(manifest.system.name, path.basename(root));
			assert.deepEqual(manifest.system.packageManagers, ["pnpm"]);
		} finally {
			await removeTempDir(root);
		}
	});

	it("infers package managers from lockfiles", async () => {
		const root = await makeTempDir("repospectra-managers-");
		try {
			await writeFile(
				root,
				"package.json",
				JSON.stringify({ name: "managers" }),
			);
			await writeFile(root, "package-lock.json", "{}");
			await writeFile(root, "yarn.lock", "");

			const { manifest } = await buildManifestFromRoot(root);
			assert.deepEqual(manifest.system.packageManagers, ["npm", "yarn"]);
		} finally {
			await removeTempDir(root);
		}
	});

	it("uses a root index.js entrypoint and classifies legacy packages as libraries", async () => {
		const root = await makeTempDir("repospectra-legacy-entry-");
		try {
			await writeFile(
				root,
				"package.json",
				JSON.stringify({ name: "legacy-lib", version: "1.0.0" }),
			);
			await writeFile(root, "index.js", "module.exports = () => 1;\n");

			const { manifest } = await buildManifestFromRoot(root);
			const component = manifest.components[0];
			assert.ok(component);
			assert.equal(component.kind, "library");
			assert.deepEqual(component.entrypoints, ["index.js"]);
		} finally {
			await removeTempDir(root);
		}
	});

	it("skips test, example, benchmark, doc, and build sources for routes, env, and database", async () => {
		const root = await makeTempDir("repospectra-node-noise-");
		try {
			await writeFile(
				root,
				"package.json",
				JSON.stringify({
					name: "noise-app",
					dependencies: {
						express: "^5.0.0",
						"drizzle-orm": "^0.44.0",
						pg: "^8.16.0",
					},
				}),
			);
			const route = (routePath: string) =>
				`const express = require("express");\nconst app = express();\napp.get("${routePath}", (req, res) => res.send("ok"));\n`;
			await writeFile(
				root,
				"src/app.js",
				`${route("/real")}const real = process.env.REAL_ENV;\n`,
			);
			await writeFile(
				root,
				"test/app.test.js",
				`${route("/test-route")}const test = process.env.TEST_SECRET;\n`,
			);
			await writeFile(
				root,
				"src/colocated.test.ts",
				`${route("/colocated-test")}const test = process.env.COLOCATED_SECRET;\n`,
			);
			await writeFile(
				root,
				"examples/demo.js",
				`${route("/example-route")}const demo = process.env.DEMO_SECRET;\n`,
			);
			await writeFile(
				root,
				"benchmarks/bench.js",
				`${route("/bench-route")}const bench = process.env.BENCH_SECRET;\n`,
			);
			await writeFile(
				root,
				"docs/snippet.js",
				`${route("/docs-route")}const docs = process.env.DOCS_SECRET;\n`,
			);
			await writeFile(
				root,
				"dist/bundle.js",
				`${route("/dist-route")}const built = process.env.DIST_SECRET;\n`,
			);
			await writeFile(
				root,
				"src/schema.ts",
				'export const users = pgTable("real_users", {});\n',
			);
			await writeFile(
				root,
				"examples/schema.ts",
				'export const demo = pgTable("example_users", {});\n',
			);
			await writeFile(
				root,
				"examples/migrations/0001.sql",
				"CREATE TABLE example_table (id INTEGER);\n",
			);
			await writeFile(
				root,
				"test/migrations/0001.sql",
				"CREATE TABLE test_table (id INTEGER);\n",
			);

			const { manifest } = await buildManifestFromRoot(root);
			const component = manifest.components[0];
			assert.ok(component);
			assert.deepEqual(
				component.routes.map((item) => item.path),
				["/real"],
			);
			assert.deepEqual(
				component.env.map((item) => item.name),
				["REAL_ENV"],
			);
			assert.equal(component.database?.engine, "postgresql");
			assert.equal(component.database?.orm, "drizzle");
			assert.deepEqual(
				component.database?.tables.map((table) => table.name),
				["real_users"],
			);
		} finally {
			await removeTempDir(root);
		}
	});

	it("gates Node routes, database, env, and docs via detector flags", async () => {
		const root = await makeTempDir("repospectra-node-flags-");
		try {
			await writeFile(
				root,
				"package.json",
				JSON.stringify({
					name: "flags-app",
					dependencies: {
						express: "^5.0.0",
						"drizzle-orm": "^0.44.0",
						pg: "^8.16.0",
					},
				}),
			);
			await writeFile(root, "README.md", "# Docs fixture\n\nDescription.\n");
			await writeFile(
				root,
				"src/app.js",
				`const express = require("express");
const app = express();
app.get("/hidden", (req, res) => res.send(process.env.HIDDEN_ENV));
`,
			);
			await writeFile(
				root,
				"src/schema.ts",
				'export const users = pgTable("hidden_users", {});\n',
			);
			await writeFile(root, ".env.example", "HIDDEN_ENV=value\n");
			await writeFile(
				root,
				"repospectra.config.json",
				JSON.stringify({
					detectors: {
						routes: false,
						database: false,
						config: false,
						docs: false,
					},
				}),
			);

			const result = await runCli([
				"scan",
				root,
				"--format",
				"json",
				"--stdout",
			]);
			assert.equal(result.code, 0, result.stderr);
			const manifest = JSON.parse(result.stdout) as Manifest;
			const component = manifest.components[0];
			assert.ok(component);
			assert.deepEqual(component.routes, []);
			assert.equal(component.database, null);
			assert.deepEqual(component.env, []);
			assert.deepEqual(component.docs, { readme: null, files: [] });
			assert.equal(manifest.system.description, null);
		} finally {
			await removeTempDir(root);
		}
	});

	it("warns and keeps raw catalog specifiers when unresolved", async () => {
		const root = await makeTempDir("repospectra-catalog-");
		try {
			await writeFile(
				root,
				"package.json",
				JSON.stringify({
					name: "catalog-missing",
					dependencies: { zod: "catalog:" },
				}),
			);
			const { manifest, warnings } = await buildManifestFromRoot(root);
			const component = manifest.components[0];
			assert.ok(component);
			assert.equal(component.dependencies.runtime[0]?.specifier, "catalog:");
			assert.equal(component.dependencies.runtime[0]?.basis, "declared");
			assert.match(warnings.join("\n"), /unresolved catalog reference.*zod/);
		} finally {
			await removeTempDir(root);
		}
	});
});
