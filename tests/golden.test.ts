import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.ts";
import { createFileIndex } from "../src/detect/files.ts";
import { runDetection } from "../src/detect/pipeline.ts";
import type { DetectorContext } from "../src/detect/registry.ts";
import { buildManifest } from "../src/manifest/builder.ts";
import type { Manifest } from "../src/manifest/schema.ts";
import { validateManifest } from "../src/manifest/validate.ts";
import { jsonRenderer } from "../src/render/json.ts";
import { markdownRenderer } from "../src/render/markdown.ts";
import { redact } from "../src/util/redact.ts";
import { fixturesDir, repoRoot } from "./support.ts";

// Golden manifests are exact renderer output (2-space JSON, canonical Markdown);
// they are excluded from Biome formatting so snapshots stay byte-stable.
const FIXTURES = ["node-full-monorepo", "airflow-dags"] as const;
const GENERATOR = { name: "repospectra", version: "0.1.0" };
const UPDATE_GOLDEN = process.env.UPDATE_GOLDEN === "1";

// Deterministic scan of the fixture without git metadata so golden output does
// not depend on the enclosing repository's HEAD or branch.
async function buildGoldenManifest(fixture: string): Promise<Manifest> {
	const root = path.join(fixturesDir, fixture);
	const config = await loadConfig({ scanRoot: root });
	const files = await createFileIndex({
		root,
		include: config.include,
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
		redact,
		limits: config.limits,
		detectors: config.detectors,
	};

	const detection = await runDetection(context);
	return buildManifest({
		root,
		git: null,
		config,
		files,
		components: detection.components,
		edges: detection.edges,
		systemHints: detection.system,
		generator: GENERATOR,
	});
}

async function assertGolden(target: string, actual: string): Promise<void> {
	if (UPDATE_GOLDEN) {
		await fs.mkdir(path.dirname(target), { recursive: true });
		await fs.writeFile(target, actual, "utf8");
		return;
	}
	const expected = await fs.readFile(target, "utf8");
	assert.equal(
		actual,
		expected,
		`Golden mismatch for ${path.relative(repoRoot, target)}; update with UPDATE_GOLDEN=1 node --test tests/golden.test.ts`,
	);
}

for (const fixture of FIXTURES) {
	describe(`golden manifest: ${fixture}`, () => {
		const goldenDir = path.join(repoRoot, "tests", "golden", fixture);
		const goldenJson = path.join(goldenDir, "manifest.json");
		const goldenMarkdown = path.join(goldenDir, "manifest.md");

		it("renders canonical JSON byte-for-byte, deterministically, and validates", async () => {
			const manifest = await buildGoldenManifest(fixture);
			const json = jsonRenderer.render(manifest);
			const repeated = jsonRenderer.render(await buildGoldenManifest(fixture));

			assert.equal(json, repeated);
			assert.equal(json.endsWith("\n"), true);
			assert.equal(json.includes(fixturesDir), false);
			assert.deepEqual(validateManifest(JSON.parse(json)), manifest);
			await assertGolden(goldenJson, json);
		});

		it("renders Markdown byte-for-byte and deterministically", async () => {
			const manifest = await buildGoldenManifest(fixture);
			const markdown = markdownRenderer.render(manifest);
			const repeated = markdownRenderer.render(
				await buildGoldenManifest(fixture),
			);

			assert.equal(markdown, repeated);
			assert.equal(markdown.endsWith("\n"), true);
			assert.equal(markdown.includes(fixturesDir), false);
			await assertGolden(goldenMarkdown, markdown);
		});
	});
}
