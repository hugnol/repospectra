import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.ts";
import { createFileIndex } from "../src/detect/files.ts";
import { buildManifest } from "../src/manifest/builder.ts";
import type { Manifest } from "../src/manifest/schema.ts";
import {
	ManifestValidationError,
	validateManifest,
} from "../src/manifest/validate.ts";
import { fixturesDir } from "./support.ts";

async function fixtureManifest(): Promise<Manifest> {
	const root = path.join(fixturesDir, "node-pnpm-monorepo");
	const config = await loadConfig({ scanRoot: root });
	const files = await createFileIndex({
		root,
		ignore: config.ignore,
		limits: config.limits,
	});
	return buildManifest({
		root,
		git: null,
		config,
		files,
		components: [],
		edges: [],
		generator: { name: "repospectra", version: "0.1.0" },
	});
}

function expectIssues(value: unknown, pattern: RegExp): void {
	assert.throws(
		() => validateManifest(value),
		(error: unknown) => {
			assert.ok(error instanceof ManifestValidationError);
			const text = error.issues
				.map((item) => `${item.path}: ${item.message}`)
				.join("\n");
			assert.match(text, pattern);
			return true;
		},
	);
}

describe("validateManifest", () => {
	it("accepts a valid manifest", async () => {
		const manifest = await fixtureManifest();
		assert.deepEqual(validateManifest(manifest), manifest);
	});

	it("rejects unknown keys via the strict schema", async () => {
		const manifest = await fixtureManifest();
		expectIssues({ ...manifest, extra: true }, /Unrecognized key/);
	});

	it("rejects duplicate component ids", async () => {
		const manifest = await fixtureManifest();
		const first = manifest.components[0];
		assert.ok(first);
		const duplicate = structuredClone(manifest);
		duplicate.components.push(structuredClone(first));
		expectIssues(duplicate, /duplicate component id/);
	});

	it("rejects graph edges that reference missing components", async () => {
		const manifest = await fixtureManifest();
		const dangling = structuredClone(manifest);
		dangling.graph.edges = [
			{ from: ".", to: "missing", type: "workspace" },
			{ from: "also-missing", to: ".", type: "workspace" },
		];
		assert.throws(
			() => validateManifest(dangling),
			(error: unknown) => {
				assert.ok(error instanceof ManifestValidationError);
				const paths = error.issues.map((item) => item.path);
				assert.deepEqual(paths, ["graph.edges[0].to", "graph.edges[1].from"]);
				return true;
			},
		);
	});

	it("requires confidence on heuristic env findings and validates docs paths", async () => {
		const manifest = await fixtureManifest();
		const component = manifest.components[0];
		assert.ok(component);

		const heuristic = structuredClone(manifest);
		const heuristicComponent = heuristic.components[0];
		assert.ok(heuristicComponent);
		heuristicComponent.env = [
			{
				name: "API_TOKEN",
				source: "src/app.ts:1",
				sensitive: true,
				basis: "heuristic",
			},
		];
		expectIssues(heuristic, /heuristic env findings require a confidence/);

		const valid = structuredClone(heuristic);
		const validComponent = valid.components[0];
		assert.ok(validComponent);
		const validEnv = validComponent.env[0];
		assert.ok(validEnv);
		validEnv.confidence = "medium";
		assert.doesNotThrow(() => validateManifest(valid));

		const absoluteDocs = structuredClone(manifest);
		const docsComponent = absoluteDocs.components[0];
		assert.ok(docsComponent);
		docsComponent.docs.files = ["/tmp/notes.md"];
		expectIssues(absoluteDocs, /absolute path is not allowed/);
	});

	it("rejects absolute path-like fields", async () => {
		const manifest = await fixtureManifest();
		const component = manifest.components[0];
		assert.ok(component);
		const absolute = structuredClone(manifest);
		const target = absolute.components[0];
		assert.ok(target);
		target.path = "/tmp/escape";
		expectIssues(absolute, /absolute path is not allowed/);
	});
});
