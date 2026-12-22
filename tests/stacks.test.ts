import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import {
	CONFIG_FILENAME,
	createDefaultConfig,
	type DetectorName,
} from "../src/config.ts";
import { applyStackSelection, parseStackList } from "../src/stacks.ts";
import { makeTempDir, removeTempDir, runCli, writeFile } from "./support.ts";

interface StackManifest {
	components: Array<{
		ecosystem: string;
		language: string | null;
		scripts: Record<string, string>;
		dependencies: {
			runtime: Array<{ name: string }>;
			dev: Array<{ name: string }>;
		};
		routes: unknown[];
	}>;
	system: {
		packageManagers: string[];
		buildSystems: string[];
	};
}

function parseManifest(stdout: string): StackManifest {
	return JSON.parse(stdout) as StackManifest;
}

async function makePolyglotRepo(): Promise<string> {
	const root = await makeTempDir("repospectra-stack-scan-");
	await writeFile(
		root,
		"package.json",
		JSON.stringify({
			name: "poly-stack",
			main: "src/index.js",
			scripts: { test: "node --test" },
			dependencies: { express: "^5.0.0" },
		}),
	);
	await writeFile(
		root,
		"src/index.js",
		`const express = require("express");
const app = express();
app.get("/api/node", (req, res) => res.send("ok"));
`,
	);
	await writeFile(
		root,
		"pyproject.toml",
		`[project]
name = "poly-python"
version = "0.1.0"
dependencies = ["fastapi>=0.115"]
`,
	);
	await writeFile(
		root,
		"app/main.py",
		`from fastapi import FastAPI
app = FastAPI()

@app.get("/api/python")
async def ping():
    return {"ok": True}
`,
	);
	// Malformed disabled roots prove disabled detectors never parse them.
	await writeFile(root, "go.mod", "go 1.22\n");
	await writeFile(root, "Cargo.toml", "[package\nname='broken'");
	return root;
}

describe("stack presets", () => {
	it("parses comma-separated and repeated values, normalizes, and dedupes", () => {
		assert.deepEqual(parseStackList([" node, python ", "node"]), [
			"node",
			"python",
		]);
		assert.deepEqual(parseStackList(["RUST"]), ["rust"]);
		assert.equal(parseStackList(["all"]), "all");
		assert.throws(() => parseStackList([]), /at least one stack/);
		assert.throws(() => parseStackList(["all,node"]), /cannot be combined/);
		assert.throws(() => parseStackList(["unknown"]), /Unknown stack/);
		assert.throws(() => parseStackList(["airflow"]), /Unknown stack/);
		assert.throws(() => parseStackList([" , "]), /at least one stack/);
	});

	it("changes only ecosystem flags and preserves shared detectors", () => {
		const config = createDefaultConfig();
		const selected = applyStackSelection(
			{ ...config.detectors, routes: false, docs: false },
			["node"],
		);
		const expected: Record<DetectorName, boolean> = {
			node: true,
			java: false,
			python: false,
			airflow: false,
			go: false,
			rust: false,
			routes: false,
			database: true,
			config: true,
			docs: false,
		};
		assert.deepEqual(selected, expected);
		assert.deepEqual(applyStackSelection(selected, "all"), {
			...selected,
			node: true,
			java: true,
			python: true,
			airflow: true,
			go: true,
			rust: true,
		});
	});

	it("scans only selected stacks and skips disabled malformed manifests", async () => {
		const root = await makePolyglotRepo();
		try {
			const nodeResult = await runCli([
				"scan",
				root,
				"--stack",
				"node",
				"--format",
				"json",
				"--stdout",
			]);
			assert.equal(nodeResult.code, 0, nodeResult.stderr);
			assert.equal(nodeResult.stderr, "");
			const nodeManifest = parseManifest(nodeResult.stdout);
			assert.equal(nodeManifest.components.length, 1);
			assert.equal(nodeManifest.components[0]?.ecosystem, "node");
			assert.deepEqual(
				nodeManifest.components[0]?.dependencies.runtime.map(
					(item) => item.name,
				),
				["express"],
			);
			assert.deepEqual(
				nodeManifest.components[0]?.routes.map((route) => {
					const item = route as { path: string };
					return item.path;
				}),
				["/api/node"],
			);

			const pythonResult = await runCli([
				"scan",
				root,
				"--stack",
				"python",
				"--format",
				"json",
				"--stdout",
			]);
			assert.equal(pythonResult.code, 0, pythonResult.stderr);
			const pythonManifest = parseManifest(pythonResult.stdout);
			assert.equal(pythonManifest.components[0]?.ecosystem, "python");
			assert.deepEqual(
				pythonManifest.components[0]?.dependencies.runtime.map(
					(item) => item.name,
				),
				["fastapi"],
			);
			assert.equal(pythonManifest.components[0]?.scripts.test, undefined);

			const combined = await runCli([
				"scan",
				root,
				"--stack",
				"node,python",
				"--format",
				"json",
				"--stdout",
			]);
			assert.equal(combined.code, 0, combined.stderr);
			const combinedManifest = parseManifest(combined.stdout);
			assert.equal(combinedManifest.components.length, 1);
			assert.deepEqual(
				combinedManifest.components[0]?.dependencies.runtime.map(
					(item) => item.name,
				),
				["express", "fastapi"],
			);
			assert.equal(combinedManifest.components[0]?.scripts.test, "node --test");

			const allResult = await runCli([
				"scan",
				root,
				"--format",
				"json",
				"--stdout",
			]);
			assert.equal(allResult.code, 1);
			assert.match(allResult.stderr, /malformed (?:go\.mod|Cargo\.toml)/);
		} finally {
			await removeTempDir(root);
		}
	});

	it("cli --stack overrides config ecosystem flags but keeps shared flags", async () => {
		const root = await makeTempDir("repospectra-stack-override-");
		try {
			await writeFile(
				root,
				"package.json",
				JSON.stringify({
					name: "override-app",
					main: "src/index.js",
					dependencies: { express: "^5.0.0" },
				}),
			);
			await writeFile(
				root,
				"src/index.js",
				`const express = require("express");
const app = express();
app.get("/hidden", (req, res) => res.send("ok"));
`,
			);
			await writeFile(
				root,
				CONFIG_FILENAME,
				JSON.stringify({ detectors: { node: false, routes: false } }),
			);

			const withoutStack = await runCli([
				"scan",
				root,
				"--format",
				"json",
				"--stdout",
			]);
			assert.equal(withoutStack.code, 0, withoutStack.stderr);
			const disabled = parseManifest(withoutStack.stdout);
			assert.equal(disabled.components[0]?.ecosystem, "unknown");

			const withStack = await runCli([
				"scan",
				root,
				"--stack",
				"node",
				"--format",
				"json",
				"--stdout",
			]);
			assert.equal(withStack.code, 0, withStack.stderr);
			const enabled = parseManifest(withStack.stdout);
			assert.equal(enabled.components[0]?.ecosystem, "node");
			assert.deepEqual(enabled.components[0]?.routes, []);
		} finally {
			await removeTempDir(root);
		}
	});

	it("rejects unknown or ambiguous stacks as usage errors", async () => {
		const root = await makeTempDir("repospectra-stack-invalid-");
		try {
			for (const args of [
				["scan", root, "--stack", "bogus", "--stdout"],
				["scan", root, "--stack", "all,node", "--stdout"],
				["scan", root, "--stack"],
			]) {
				const result = await runCli(args);
				assert.equal(result.code, 1, args.join(" "));
				assert.match(result.stderr, /stack/i);
			}
		} finally {
			await removeTempDir(root);
		}
	});

	it("init --stack writes scoped detector flags and respects --force", async () => {
		const root = await makeTempDir("repospectra-stack-init-");
		try {
			const write = await runCli(["init", root, "--stack", "node,python"]);
			assert.equal(write.code, 0, write.stderr);
			const config = JSON.parse(
				await fs.readFile(path.join(root, CONFIG_FILENAME), "utf8"),
			) as { detectors: Record<DetectorName, boolean> };
			assert.deepEqual(config.detectors, {
				node: true,
				java: false,
				python: true,
				airflow: true,
				go: false,
				rust: false,
				routes: true,
				database: true,
				config: true,
				docs: true,
			});

			const noOverwrite = await runCli(["init", root, "--stack", "rust"]);
			assert.equal(noOverwrite.code, 1);
			assert.match(noOverwrite.stderr, /already exists/);

			const overwrite = await runCli([
				"init",
				root,
				"--stack",
				"rust",
				"--force",
			]);
			assert.equal(overwrite.code, 0, overwrite.stderr);
			const updated = JSON.parse(
				await fs.readFile(path.join(root, CONFIG_FILENAME), "utf8"),
			) as { detectors: Record<DetectorName, boolean> };
			assert.equal(updated.detectors.rust, true);
			assert.equal(updated.detectors.node, false);

			const invalid = await runCli(["init", root, "--stack", "unknown"]);
			assert.equal(invalid.code, 1);
			assert.match(invalid.stderr, /Unknown stack/);
		} finally {
			await removeTempDir(root);
		}
	});
});
