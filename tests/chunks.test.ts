import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.ts";
import { nodeDetector } from "../src/detect/ecosystems/node/index.ts";
import { createFileIndex } from "../src/detect/files.ts";
import type { DetectorContext } from "../src/detect/registry.ts";
import { buildManifest } from "../src/manifest/builder.ts";
import type { Manifest } from "../src/manifest/schema.ts";
import { chunksRenderer } from "../src/render/chunks.ts";
import { getRenderer, listFormats } from "../src/render/index.ts";
import {
	allDetectors,
	fixturesDir,
	makeTempDir,
	removeTempDir,
	runCli,
	writeFile,
} from "./support.ts";

const GENERATOR = { name: "repospectra", version: "0.2.0" };

async function buildFixtureManifest(
	fixture: string,
	generatedAt?: string,
): Promise<Manifest> {
	const root = path.join(fixturesDir, fixture);
	const config = await loadConfig({ scanRoot: root });
	const files = await createFileIndex({
		root,
		ignore: config.ignore,
		limits: config.limits,
	});
	const context: DetectorContext = {
		root,
		files,
		git: { getMetadata: async () => null },
		read: (relativePath: string) => files.readText(relativePath),
		readJson: <T = unknown>(relativePath: string) =>
			files.readJson<T>(relativePath),
		warn: () => {},
		redact: (value: string) => value,
		limits: config.limits,
		detectors: { ...allDetectors },
	};
	const detection = await nodeDetector.detect(context);
	return buildManifest({
		root,
		git: null,
		config,
		files,
		components: detection.components,
		edges: detection.edges,
		systemHints: detection.system,
		generator: GENERATOR,
		...(generatedAt === undefined ? {} : { generatedAt }),
	});
}

function parseLines(output: string): Array<Record<string, unknown>> {
	const lines = output.split("\n");
	assert.equal(lines[lines.length - 1], "");
	return lines.slice(0, -1).map((line) => {
		const value: unknown = JSON.parse(line);
		assert.equal(typeof value, "object");
		assert.ok(value !== null);
		return value as Record<string, unknown>;
	});
}

describe("chunks renderer", () => {
	it("is registered alongside json and markdown", () => {
		assert.ok(getRenderer("chunks"));
		assert.deepEqual(listFormats(), ["chunks", "json", "markdown"]);
		assert.equal(getRenderer("chunks")?.extension, ".ndjson");
	});

	it("emits one system record then one record per component, NDJSON", async () => {
		const manifest = await buildFixtureManifest("node-pnpm-monorepo");
		const output = chunksRenderer.render(manifest);
		assert.equal(output.endsWith("\n"), true);
		assert.equal(output.endsWith("\n\n"), false);

		const records = parseLines(output);
		assert.equal(records.length, manifest.components.length + 1);

		const system = records[0];
		assert.ok(system);
		assert.equal(system.type, "system");
		assert.equal(system.schemaVersion, manifest.schemaVersion);
		assert.ok("repository" in system);
		assert.ok("system" in system);
		assert.ok("graph" in system);
		assert.equal("components" in system, false);

		const componentRecords = records.slice(1);
		assert.deepEqual(
			componentRecords.map((record) => record.id),
			manifest.components.map((component) => component.id),
		);
		for (const record of componentRecords) {
			assert.equal(record.type, "component");
			assert.equal(record.schemaVersion, manifest.schemaVersion);
			assert.equal("type" in record, true);
			assert.ok("name" in record);
			assert.ok("routes" in record);
		}
	});

	it("renders byte-identically across repeated runs", async () => {
		const manifest = await buildFixtureManifest("node-pnpm-monorepo");
		assert.equal(
			chunksRenderer.render(manifest),
			chunksRenderer.render(manifest),
		);
	});

	it("keeps each component record self-contained and sorted by id", async () => {
		const manifest = await buildFixtureManifest("node-pnpm-monorepo");
		const records = parseLines(chunksRenderer.render(manifest)).slice(1);
		const ids = records.map((record) => String(record.id));
		const sorted = [...ids].sort();
		assert.deepEqual(ids, sorted);
		// Every component record carries its own facts, not just a reference.
		const server = records.find((record) => record.name === "@fixture/server");
		assert.ok(server);
		assert.equal(server.id, "apps/server");
		assert.ok("dependencies" in server);
		assert.ok("entrypoints" in server);
		assert.ok("ecosystem" in server);
		assert.ok("scripts" in server);
	});

	it("never prints absolute paths or home directories", async () => {
		const manifest = await buildFixtureManifest("node-pnpm-monorepo");
		const output = chunksRenderer.render(manifest);
		assert.equal(output.includes(fixturesDir), false);
		assert.equal(output.includes("/home/"), false);
	});

	it("includes generatedAt only when the manifest carries it", async () => {
		const without = await buildFixtureManifest("node-single");
		const withoutSystem = parseLines(chunksRenderer.render(without))[0];
		assert.ok(withoutSystem);
		assert.equal("generatedAt" in withoutSystem, false);

		const withStamp = await buildFixtureManifest(
			"node-single",
			"2026-12-17T00:00:00.000Z",
		);
		const system = parseLines(chunksRenderer.render(withStamp))[0];
		assert.ok(system);
		assert.equal(system.generatedAt, "2026-12-17T00:00:00.000Z");
		// generatedAt belongs to the system record only, not components.
		const componentLines = chunksRenderer
			.render(withStamp)
			.split("\n")
			.slice(1, -1);
		for (const line of componentLines) {
			assert.equal(line.includes("generatedAt"), false);
		}
	});

	it("matches the JSON renderer's canonical key order within records", async () => {
		const manifest = await buildFixtureManifest("node-pnpm-monorepo");
		const systemLine = chunksRenderer.render(manifest).split("\n")[0];
		assert.ok(systemLine);
		const system = JSON.parse(systemLine) as Record<string, unknown>;
		// type and schemaVersion lead; repository/system/graph follow in order.
		assert.deepEqual(Object.keys(system).slice(0, 3), [
			"type",
			"schemaVersion",
			"generator",
		]);
		assert.deepEqual(Object.keys(system).slice(-3), [
			"repository",
			"system",
			"graph",
		]);
	});

	it("is reachable through the CLI with --format chunks --stdout", async () => {
		const root = await makeTempDir("repospectra-chunks-cli-");
		try {
			await writeFile(
				root,
				"package.json",
				JSON.stringify({ name: "chunks-fixture", version: "1.0.0" }),
			);
			await writeFile(root, "src/index.js", "export const ok = true;\n");
			const result = await runCli(
				["scan", root, "--format", "chunks", "--stdout"],
				{ cwd: root },
			);
			assert.equal(result.code, 0, result.stderr);
			const records = parseLines(result.stdout);
			assert.equal(records.length, 2);
			assert.equal(records[0]?.type, "system");
			assert.equal(records[1]?.type, "component");
			assert.equal(records[1]?.id, ".");
		} finally {
			await removeTempDir(root);
		}
	});

	it("writes repospectra.ndjson by default and honors --out", async () => {
		const root = await makeTempDir("repospectra-chunks-out-");
		try {
			await writeFile(
				root,
				"package.json",
				JSON.stringify({ name: "chunks-out", version: "1.0.0" }),
			);
			const generated = await runCli(["scan", root, "--format", "chunks"], {
				cwd: root,
			});
			assert.equal(generated.code, 0, generated.stderr);
			const fs = await import("node:fs/promises");
			const defaultPath = path.join(root, "repospectra.ndjson");
			const written = await fs.readFile(defaultPath, "utf8");
			assert.equal(parseLines(written).length, 2);

			const custom = await runCli(
				["scan", root, "--format", "chunks", "--out", "custom.ndjson"],
				{ cwd: root },
			);
			assert.equal(custom.code, 0, custom.stderr);
			const customPath = path.join(root, "custom.ndjson");
			assert.ok(await fs.stat(customPath));
		} finally {
			await removeTempDir(root);
		}
	});

	it("supports --check and --strict with the chunks format", async () => {
		const root = await makeTempDir("repospectra-chunks-check-");
		try {
			await writeFile(
				root,
				"package.json",
				JSON.stringify({ name: "chunks-check", version: "1.0.0" }),
			);
			await writeFile(root, "src/index.js", "export const ok = true;\n");
			const generated = await runCli(
				["scan", root, "--format", "chunks", "--strict"],
				{ cwd: root },
			);
			assert.equal(generated.code, 0, generated.stderr);

			const fresh = await runCli(
				["scan", root, "--format", "chunks", "--check", "--strict"],
				{ cwd: root },
			);
			assert.equal(fresh.code, 0, fresh.stderr);
		} finally {
			await removeTempDir(root);
		}
	});
});
