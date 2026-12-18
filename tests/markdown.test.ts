import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.ts";
import { nodeDetector } from "../src/detect/ecosystems/node/index.ts";
import { createFileIndex } from "../src/detect/files.ts";
import type { DetectorContext } from "../src/detect/registry.ts";
import { buildManifest } from "../src/manifest/builder.ts";
import type {
	Component,
	Dependency,
	Manifest,
} from "../src/manifest/schema.ts";
import { jsonRenderer } from "../src/render/json.ts";
import { markdownRenderer } from "../src/render/markdown.ts";
import { allDetectors, fixturesDir } from "./support.ts";

const GENERATOR = { name: "repospectra", version: "0.1.0" };

const MONOREPO_MARKDOWN = `# @fixture/monorepo

## System

- **ID:** \`@fixture/monorepo\`
- **Repository:** \`node-pnpm-monorepo\` (root \`.\`)
- **Components:** 4
- **Languages:** \`typescript\` (3 files)
- **Package managers:** \`pnpm@12.29.0\`
- **Build systems:** \`turbo\`
- **Frameworks:** \`hono\` (^5.0.0), \`vitest\` (^3.0.0)

## Component: @fixture/monorepo (\`.\`)

- **Kind:** \`workspace-root\`
- **Ecosystem:** \`node\`
- **Language:** \`typescript\`
- **Path:** \`.\`
- **Routes:** 0
- **Scripts:** \`build\` (commands in JSON)
- **Dev dependencies:** 1 (see JSON)

## Component: @fixture/server (\`apps/server\`)

- **Kind:** \`application\`
- **Ecosystem:** \`node\`
- **Language:** \`typescript\`
- **Path:** \`apps/server\`
- **Entrypoints:** \`src/index.ts\`
- **Frameworks:** \`hono\` (^5.0.0), \`vitest\` (^3.0.0)
- **Routes:** 0
- **Scripts:** \`dev\`, \`start\` (commands in JSON)
- **Runtime dependencies:** \`hono\` (^5.0.0), \`zod\` (^4.0.0)
- **Internal dependencies:** \`@fixture/db\` (workspace:*)
- **Dev dependencies:** 1 (see JSON)

## Component: @fixture/config (\`packages/config\`)

- **Kind:** \`library\`
- **Ecosystem:** \`node\`
- **Language:** \`typescript\`
- **Path:** \`packages/config\`
- **Entrypoints:** \`src/index.ts\`
- **Routes:** 0

## Component: @fixture/db (\`packages/db\`)

- **Kind:** \`library\`
- **Ecosystem:** \`node\`
- **Language:** \`typescript\`
- **Path:** \`packages/db\`
- **Entrypoints:** \`dist/index.d.ts\`, \`dist/index.js\`, \`src/index.ts\`
- **Routes:** 0
- **Runtime dependencies:** \`zod\` (^4.0.0)

## Graph

- \`apps/server\` → \`packages/db\` (\`workspace\`)
`;

async function buildFixtureManifest(fixture: string): Promise<Manifest> {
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
	});
}

function syntheticComponent(runtime: Dependency[]): Component {
	return {
		id: "svc",
		name: "svc",
		path: "svc",
		kind: "application",
		ecosystem: "node",
		language: "typescript",
		entrypoints: ["src/index.ts"],
		scripts: { build: "secret-looking-command" },
		dependencies: {
			runtime,
			dev: [{ name: "vitest", basis: "declared" }],
			internal: [{ name: "@fixture/db", basis: "declared" }],
		},
		frameworks: [],
		env: [],
		config: { keys: [], profiles: [], basePath: null },
		routes: [],
		database: null,
		docs: { readme: null, files: [] },
	};
}

async function buildSyntheticManifest(
	runtime: Dependency[],
): Promise<Manifest> {
	const root = path.join(fixturesDir, "node-single");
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
		components: [syntheticComponent(runtime)],
		edges: [],
		generator: GENERATOR,
	});
}

describe("markdown renderer", () => {
	it("renders a golden manifest for node-pnpm-monorepo", async () => {
		const manifest = await buildFixtureManifest("node-pnpm-monorepo");
		assert.equal(markdownRenderer.render(manifest), MONOREPO_MARKDOWN);
	});

	it("renders deterministically with a single title and trailing newline", async () => {
		const manifest = await buildFixtureManifest("node-pnpm-monorepo");
		const first = markdownRenderer.render(manifest);
		const second = markdownRenderer.render(manifest);
		assert.equal(first, second);
		assert.equal(first.endsWith("\n"), true);
		assert.equal(first.endsWith("\n\n"), false);
		const titles = first.split("\n").filter((line) => line.startsWith("# "));
		assert.deepEqual(titles, ["# @fixture/monorepo"]);
		assert.match(first, /\n## System\n/);
		assert.match(first, /\n## Graph\n/);
	});

	it("never prints absolute paths or script command values", async () => {
		const manifest = await buildFixtureManifest("node-pnpm-monorepo");
		const markdown = markdownRenderer.render(manifest);
		assert.equal(markdown.includes(fixturesDir), false);
		assert.equal(markdown.includes("/home/"), false);
		assert.equal(markdown.includes("tsx watch"), false);
		assert.equal(markdown.includes("node src/index.ts"), false);
	});

	it("caps runtime dependencies at ten and reports the remainder", async () => {
		const runtime: Dependency[] = Array.from({ length: 12 }, (_, index) => ({
			name: `dep-${String(index + 1).padStart(2, "0")}`,
			specifier: "^1.0.0",
			basis: "declared" as const,
		}));
		const manifest = await buildSyntheticManifest(runtime);
		const markdown = markdownRenderer.render(manifest);

		assert.match(markdown, /`dep-01` \(\^1\.0\.0\)/);
		assert.match(markdown, /`dep-10` \(\^1\.0\.0\)/);
		assert.doesNotMatch(markdown, /`dep-11`/);
		assert.match(markdown, /and 2 more \(see JSON\)/);
		assert.match(markdown, /- \*\*Internal dependencies:\*\* `@fixture\/db`/);
		assert.match(markdown, /- \*\*Dev dependencies:\*\* 1 \(see JSON\)/);
	});

	it("includes generatedAt only when the manifest carries it", async () => {
		const root = path.join(fixturesDir, "node-single");
		const config = await loadConfig({ scanRoot: root });
		const files = await createFileIndex({
			root,
			ignore: config.ignore,
			limits: config.limits,
		});
		const manifest = buildManifest({
			root,
			git: null,
			config,
			files,
			components: [],
			edges: [],
			generator: GENERATOR,
			generatedAt: "2026-12-17T00:00:00.000Z",
		});
		const markdown = markdownRenderer.render(manifest);
		assert.match(markdown, /- \*\*Generated:\*\* 2026-12-17T00:00:00\.000Z/);
	});
});

describe("json renderer", () => {
	it("keeps canonical deterministic output with a trailing newline", async () => {
		const manifest = await buildFixtureManifest("node-pnpm-monorepo");
		const first = jsonRenderer.render(manifest);
		const second = jsonRenderer.render(manifest);
		assert.equal(first, second);
		assert.equal(first.endsWith("\n"), true);
		assert.deepEqual(JSON.parse(first), manifest);
		assert.equal(jsonRenderer.extension, ".json");
	});
});
