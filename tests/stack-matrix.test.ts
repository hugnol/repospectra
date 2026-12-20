import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import type { EnvVar, Manifest, Route } from "../src/manifest/schema.ts";
import { validateManifest } from "../src/manifest/validate.ts";
import {
	fixturesDir,
	makeTempDir,
	removeTempDir,
	runCli,
	writeFile,
} from "./support.ts";

interface StackContract {
	name: string;
	fixture: string;
	packageManager: string;
	buildSystems: string[];
}

const STACKS: readonly StackContract[] = [
	{
		name: "node",
		fixture: "node-full-monorepo",
		packageManager: "pnpm@9.15.0",
		buildSystems: ["turbo"],
	},
	{
		name: "java-maven",
		fixture: "java-maven-multimodule",
		packageManager: "maven",
		buildSystems: ["maven"],
	},
	{
		name: "java-gradle",
		fixture: "java-gradle-spring",
		packageManager: "gradle",
		buildSystems: ["gradle"],
	},
	{
		name: "python",
		fixture: "python-uv",
		packageManager: "uv",
		buildSystems: [],
	},
	{
		name: "go",
		fixture: "go-mod",
		packageManager: "go",
		buildSystems: ["go"],
	},
	{
		name: "rust",
		fixture: "rust-workspace",
		packageManager: "cargo",
		buildSystems: ["cargo"],
	},
];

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
	return {
		manifest: validateManifest(JSON.parse(result.stdout)),
		raw: result.stdout,
		stderr: result.stderr,
	};
}

function strictKeepsRoute(route: Route): boolean {
	return !(route.basis === "heuristic" && route.confidence === "low");
}

function strictKeepsEnv(env: EnvVar): boolean {
	return !(env.basis === "heuristic" && env.confidence === "low");
}

function allRoutes(manifest: Manifest): Route[] {
	return manifest.components.flatMap((component) => component.routes);
}

function allEnv(manifest: Manifest): EnvVar[] {
	return manifest.components.flatMap((component) => component.env);
}

describe("cross-stack regression matrix", () => {
	for (const stack of STACKS) {
		it(`${stack.name}: workspace, routes, tables, env, determinism, and strict filtering`, async () => {
			const root = path.join(fixturesDir, stack.fixture);
			const first = await scanJson(root);
			const second = await scanJson(root);
			assert.equal(first.stderr, "");
			assert.equal(first.raw, second.raw);

			const manifest = first.manifest;
			assert.ok(manifest.components.length > 1);
			assert.equal(manifest.components[0]?.id, ".");
			assert.ok(manifest.graph.edges.length > 0);
			assert.deepEqual(
				manifest.components.map((component) => component.id),
				manifest.components.map((component) => component.id).sort(),
			);
			assert.ok(allRoutes(manifest).length > 0);
			assert.ok(
				manifest.components.some(
					(component) => (component.database?.tables.length ?? 0) > 0,
				),
			);
			assert.ok(allEnv(manifest).length > 0);
			assert.ok(manifest.system.packageManagers.includes(stack.packageManager));
			assert.deepEqual(manifest.system.buildSystems, stack.buildSystems);

			const strict = await scanJson(root, ["--strict"]);
			assert.equal(strict.stderr, "");
			assert.deepEqual(
				allRoutes(strict.manifest),
				allRoutes(manifest).filter(strictKeepsRoute),
			);
			assert.deepEqual(
				allEnv(strict.manifest),
				allEnv(manifest).filter(strictKeepsEnv),
			);
		});
	}

	it("merges Node and Python roots into one validated component", async () => {
		const root = await makeTempDir("repospectra-stack-polyglot-");
		try {
			await writeFile(
				root,
				"package.json",
				JSON.stringify({
					name: "poly-root",
					private: true,
					scripts: { test: "node --test" },
					devDependencies: { grunt: "^1.6.1" },
				}),
			);
			await writeFile(
				root,
				"pyproject.toml",
				`[project]
name = "poly-python"
version = "0.1.0"
requires-python = ">=3.11"
dependencies = ["fastapi>=0.115"]
`,
			);
			await writeFile(
				root,
				"app/main.py",
				`from fastapi import FastAPI

app = FastAPI()


@app.get("/api/hello")
async def hello():
    return {"ok": True}
`,
			);

			const { manifest, stderr } = await scanJson(root);
			assert.equal(stderr, "");
			assert.equal(manifest.components.length, 1);
			const merged = manifest.components[0];
			assert.ok(merged);
			assert.equal(merged.id, ".");
			assert.equal(merged.ecosystem, "python");
			assert.equal(merged.name, "poly-python");
			assert.equal(merged.language, "python");
			assert.equal(merged.scripts.test, "node --test");
			assert.deepEqual(
				merged.dependencies.dev.map((item) => item.name),
				["grunt"],
			);
			assert.deepEqual(
				merged.dependencies.runtime.map((item) => item.name),
				["fastapi"],
			);
			assert.deepEqual(
				merged.routes.map((item) => `${item.method} ${item.path}`),
				["GET /api/hello"],
			);
		} finally {
			await removeTempDir(root);
		}
	});
});
