import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import {
	CONFIG_FILENAME,
	createDefaultConfig,
	loadConfig,
} from "../src/config.ts";
import { makeTempDir, removeTempDir, runCli, writeFile } from "./support.ts";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(import.meta.dirname, "..");
const cliPath = path.join(repoRoot, "src", "cli.ts");
const monorepoFixture = path.join(
	repoRoot,
	"tests",
	"fixtures",
	"node-pnpm-monorepo",
);

async function makeNodeRepo(prefix: string): Promise<string> {
	const root = await makeTempDir(prefix);
	await writeFile(
		root,
		"package.json",
		JSON.stringify({ name: "cli-fixture", main: "src/index.js" }),
	);
	await writeFile(root, "src/index.js", "export const x = 1;\n");
	return root;
}

async function exists(target: string): Promise<boolean> {
	try {
		await fs.stat(target);
		return true;
	} catch {
		return false;
	}
}

describe("cli", () => {
	it("--version prints the version", async () => {
		const { stdout } = await execFileAsync(process.execPath, [
			cliPath,
			"--version",
		]);
		assert.equal(stdout.trim(), "0.2.0");
	});

	it("--help lists implemented commands and scan flags", async () => {
		const { stdout } = await execFileAsync(process.execPath, [
			cliPath,
			"--help",
		]);
		assert.match(stdout, /Usage:/);
		assert.match(stdout, /\bscan\b/);
		assert.match(stdout, /\binit\b/);
		assert.match(stdout, /\bhook\b/);
		assert.match(stdout, /\bvalidate\b/);
		for (const flag of [
			"--format",
			"--stack",
			"--out",
			"--stdout",
			"--timestamp",
			"--strict",
			"--check",
			"--max-files",
			"--max-file-bytes",
			"--force",
		]) {
			assert.match(stdout, new RegExp(flag));
		}
		assert.doesNotMatch(stdout, /not implemented yet/);
	});
});

describe("scan", () => {
	it("--stdout with --format json emits sorted JSON with a root component and workspace edges", async () => {
		const result = await runCli([
			"scan",
			monorepoFixture,
			"--format",
			"json",
			"--stdout",
		]);
		assert.equal(result.code, 0);
		assert.equal(result.stderr, "");

		const manifest = JSON.parse(result.stdout) as {
			schemaVersion: number;
			repository: { root: string };
			components: Array<{ id: string; kind: string }>;
			graph: { edges: Array<{ from: string; to: string; type: string }> };
		};
		assert.equal(manifest.schemaVersion, 1);
		assert.equal(manifest.repository.root, ".");
		assert.deepEqual(
			manifest.components.map((component) => component.id),
			[".", "apps/server", "packages/config", "packages/db"],
		);
		assert.equal(manifest.components[0]?.kind, "workspace-root");
		assert.deepEqual(manifest.graph.edges, [
			{ from: "apps/server", to: "packages/db", type: "workspace" },
		]);
		assert.equal(result.stdout.endsWith("\n"), true);
	});

	it("--stdout with the default formats prints JSON then Markdown", async () => {
		const result = await runCli(["scan", monorepoFixture, "--stdout"]);
		assert.equal(result.code, 0);
		assert.equal(result.stdout.startsWith("{\n"), true);
		assert.match(result.stdout, /\n# @fixture\/monorepo\n/);
		assert.match(
			result.stdout,
			/\n## Component: @fixture\/server \(`apps\/server`\)/,
		);
	});

	it("is byte-identical across repeated default scans (JSON + Markdown)", async () => {
		const first = await runCli(["scan", monorepoFixture, "--stdout"]);
		const second = await runCli(["scan", monorepoFixture, "--stdout"]);
		assert.equal(first.code, 0);
		assert.equal(second.code, 0);
		assert.equal(first.stdout, second.stdout);
	});

	it("is byte-identical across repeated Markdown scans", async () => {
		const first = await runCli([
			"scan",
			monorepoFixture,
			"--format",
			"markdown",
			"--stdout",
		]);
		const second = await runCli([
			"scan",
			monorepoFixture,
			"--format",
			"markdown",
			"--stdout",
		]);
		assert.equal(first.code, 0);
		assert.equal(second.code, 0);
		assert.equal(first.stdout, second.stdout);
	});

	it("--timestamp includes generatedAt", async () => {
		const result = await runCli([
			"scan",
			monorepoFixture,
			"--format",
			"json",
			"--stdout",
			"--timestamp",
		]);
		assert.equal(result.code, 0);
		const manifest = JSON.parse(result.stdout) as { generatedAt?: string };
		assert.ok(typeof manifest.generatedAt === "string");
		assert.match(manifest.generatedAt, /^\d{4}-\d{2}-\d{2}T/);
	});

	it("exits 2 on invalid config", async () => {
		const root = await makeTempDir("repospectra-cli-config-");
		try {
			await writeFile(
				root,
				"package.json",
				JSON.stringify({ name: "bad-config" }),
			);
			await writeFile(
				root,
				"repospectra.config.json",
				JSON.stringify({ unknown: true }),
			);
			const result = await runCli(["scan", root, "--stdout"]);
			assert.equal(result.code, 2);
			assert.equal(result.stdout, "");
			assert.match(result.stderr, /Invalid config/);
		} finally {
			await removeTempDir(root);
		}
	});

	it("exits 1 on a malformed package.json", async () => {
		const root = await makeTempDir("repospectra-cli-malformed-");
		try {
			await writeFile(root, "package.json", "{");
			const result = await runCli(["scan", root, "--stdout"]);
			assert.equal(result.code, 1);
			assert.equal(result.stdout, "");
			assert.match(result.stderr, /Malformed package\.json/);
		} finally {
			await removeTempDir(root);
		}
	});

	it("exits 2 on unknown output format in config", async () => {
		const root = await makeTempDir("repospectra-cli-format-");
		try {
			await writeFile(
				root,
				"package.json",
				JSON.stringify({ name: "bad-format" }),
			);
			await writeFile(
				root,
				"repospectra.config.json",
				JSON.stringify({
					output: {
						files: [{ format: "yaml", path: "repospectra.yaml" }],
					},
				}),
			);
			const result = await runCli(["scan", root, "--stdout"]);
			assert.equal(result.code, 2);
			assert.match(result.stderr, /Unknown output format "yaml"/);
			assert.match(result.stderr, /json/);
		} finally {
			await removeTempDir(root);
		}
	});

	it("exits 2 and lists registered formats on unknown --format", async () => {
		const root = await makeNodeRepo("repospectra-cli-format-flag-");
		try {
			const result = await runCli([
				"scan",
				root,
				"--format",
				"yaml",
				"--stdout",
			]);
			assert.equal(result.code, 2);
			assert.equal(result.stdout, "");
			assert.match(result.stderr, /Unknown output format "yaml"/);
			assert.match(result.stderr, /chunks, json, markdown/);
		} finally {
			await removeTempDir(root);
		}
	});

	it("writes JSON and Markdown output files by default", async () => {
		const root = await makeNodeRepo("repospectra-cli-write-");
		try {
			const result = await runCli(["scan", root]);
			assert.equal(result.code, 0);
			assert.equal(result.stdout, "");

			const json = await fs.readFile(
				path.join(root, "repospectra.json"),
				"utf8",
			);
			const manifest = JSON.parse(json) as {
				components: Array<{ id: string; language: string | null }>;
			};
			assert.equal(manifest.components[0]?.id, ".");
			assert.equal(manifest.components[0]?.language, "javascript");

			const markdown = await fs.readFile(
				path.join(root, "repospectra.md"),
				"utf8",
			);
			assert.match(markdown, /^# cli-fixture\n/);
			assert.match(markdown, /## Component: cli-fixture \(`\.`\)/);
			assert.equal(markdown.endsWith("\n"), true);
		} finally {
			await removeTempDir(root);
		}
	});

	it("--format json writes only JSON", async () => {
		const root = await makeNodeRepo("repospectra-cli-json-");
		try {
			const result = await runCli(["scan", root, "--format", "json"]);
			assert.equal(result.code, 0);
			assert.equal(await exists(path.join(root, "repospectra.json")), true);
			assert.equal(await exists(path.join(root, "repospectra.md")), false);
		} finally {
			await removeTempDir(root);
		}
	});

	it("--format markdown writes only Markdown", async () => {
		const root = await makeNodeRepo("repospectra-cli-markdown-");
		try {
			const result = await runCli(["scan", root, "--format", "markdown"]);
			assert.equal(result.code, 0);
			assert.equal(await exists(path.join(root, "repospectra.md")), true);
			assert.equal(await exists(path.join(root, "repospectra.json")), false);
			const markdown = await fs.readFile(
				path.join(root, "repospectra.md"),
				"utf8",
			);
			assert.match(markdown, /^# cli-fixture\n/);
		} finally {
			await removeTempDir(root);
		}
	});

	it("--format uses configured paths for requested formats", async () => {
		const root = await makeNodeRepo("repospectra-cli-format-path-");
		try {
			await writeFile(
				root,
				"repospectra.config.json",
				JSON.stringify({
					output: {
						files: [
							{ format: "json", path: "out/custom.json" },
							{ format: "markdown", path: "out/custom.md" },
						],
					},
				}),
			);
			const result = await runCli(["scan", root, "--format", "markdown"]);
			assert.equal(result.code, 0);
			assert.equal(await exists(path.join(root, "out/custom.md")), true);
			assert.equal(await exists(path.join(root, "repospectra.md")), false);
			assert.equal(await exists(path.join(root, "out/custom.json")), false);
		} finally {
			await removeTempDir(root);
		}
	});

	it("--format trims whitespace and accepts repeated flags", async () => {
		const root = await makeNodeRepo("repospectra-cli-format-repeat-");
		try {
			const result = await runCli([
				"scan",
				root,
				"--format",
				" json , markdown ",
				"--format",
				"markdown",
				"--stdout",
			]);
			assert.equal(result.code, 0);
			assert.equal(result.stdout.startsWith("{\n"), true);
			assert.match(result.stdout, /\n# cli-fixture\n/);
			assert.equal(result.stdout.match(/\n# cli-fixture\n/g)?.length, 1);
		} finally {
			await removeTempDir(root);
		}
	});

	it("--out writes a single selected format relative to the scan root", async () => {
		const root = await makeNodeRepo("repospectra-cli-out-");
		try {
			const result = await runCli([
				"scan",
				root,
				"--format",
				"json",
				"--out",
				"nested/manifest.json",
			]);
			assert.equal(result.code, 0);
			assert.equal(result.stdout, "");

			const text = await fs.readFile(
				path.join(root, "nested", "manifest.json"),
				"utf8",
			);
			const manifest = JSON.parse(text) as {
				components: Array<{ id: string }>;
			};
			assert.equal(manifest.components[0]?.id, ".");
		} finally {
			await removeTempDir(root);
		}
	});

	it("--out is scan-root relative even when output.dir is set", async () => {
		const root = await makeNodeRepo("repospectra-cli-out-dir-");
		try {
			await writeFile(
				root,
				"repospectra.config.json",
				JSON.stringify({ output: { dir: "artifacts" } }),
			);
			const result = await runCli([
				"scan",
				root,
				"--format",
				"json",
				"--out",
				"manifest.json",
			]);
			assert.equal(result.code, 0);
			assert.equal(await exists(path.join(root, "manifest.json")), true);
			assert.equal(
				await exists(path.join(root, "artifacts", "manifest.json")),
				false,
			);
		} finally {
			await removeTempDir(root);
		}
	});

	it("--out without a single format is a usage error", async () => {
		const root = await makeNodeRepo("repospectra-cli-out-conflict-");
		try {
			const withoutFormat = await runCli([
				"scan",
				root,
				"--out",
				"manifest.json",
			]);
			assert.equal(withoutFormat.code, 1);
			assert.match(withoutFormat.stderr, /--out requires exactly one output/);

			const multiple = await runCli([
				"scan",
				root,
				"--format",
				"json,markdown",
				"--out",
				"manifest.json",
			]);
			assert.equal(multiple.code, 1);
			assert.match(multiple.stderr, /--out requires exactly one output/);
		} finally {
			await removeTempDir(root);
		}
	});

	it("--stdout suppresses file writes", async () => {
		const root = await makeNodeRepo("repospectra-cli-stdout-");
		try {
			const result = await runCli(["scan", root, "--stdout"]);
			assert.equal(result.code, 0);
			assert.equal(await exists(path.join(root, "repospectra.json")), false);
			assert.equal(await exists(path.join(root, "repospectra.md")), false);
		} finally {
			await removeTempDir(root);
		}
	});

	it("--stdout cannot be combined with --out or --check", async () => {
		const root = await makeNodeRepo("repospectra-cli-stdout-conflict-");
		try {
			const withOut = await runCli([
				"scan",
				root,
				"--stdout",
				"--format",
				"json",
				"--out",
				"x.json",
			]);
			assert.equal(withOut.code, 1);
			assert.match(withOut.stderr, /--stdout cannot be combined with --out/);

			const withCheck = await runCli(["scan", root, "--stdout", "--check"]);
			assert.equal(withCheck.code, 1);
			assert.match(
				withCheck.stderr,
				/--stdout cannot be combined with --check/,
			);
		} finally {
			await removeTempDir(root);
		}
	});

	it("--check exits 0 when outputs are fresh", async () => {
		const root = await makeNodeRepo("repospectra-cli-check-fresh-");
		try {
			const write = await runCli(["scan", root]);
			assert.equal(write.code, 0);

			const check = await runCli(["scan", root, "--check"]);
			assert.equal(check.code, 0);
			assert.equal(check.stdout, "");
			assert.equal(check.stderr, "");
		} finally {
			await removeTempDir(root);
		}
	});

	it("--check exits 1 on stale output without overwriting it", async () => {
		const root = await makeNodeRepo("repospectra-cli-check-stale-");
		try {
			const write = await runCli(["scan", root]);
			assert.equal(write.code, 0);

			await fs.writeFile(
				path.join(root, "repospectra.md"),
				"stale content\n",
				"utf8",
			);
			const check = await runCli(["scan", root, "--check"]);
			assert.equal(check.code, 1);
			assert.match(check.stderr, /stale output: repospectra\.md/);
			assert.equal(
				await fs.readFile(path.join(root, "repospectra.md"), "utf8"),
				"stale content\n",
			);
		} finally {
			await removeTempDir(root);
		}
	});

	it("--check exits 1 when an output is missing", async () => {
		const root = await makeNodeRepo("repospectra-cli-check-missing-");
		try {
			const write = await runCli(["scan", root]);
			assert.equal(write.code, 0);
			await fs.rm(path.join(root, "repospectra.json"));

			const check = await runCli(["scan", root, "--check"]);
			assert.equal(check.code, 1);
			assert.match(check.stderr, /missing output: repospectra\.json/);
			assert.equal(await exists(path.join(root, "repospectra.json")), false);
		} finally {
			await removeTempDir(root);
		}
	});

	it("--check with --out checks that single path", async () => {
		const root = await makeNodeRepo("repospectra-cli-check-out-");
		try {
			const write = await runCli([
				"scan",
				root,
				"--format",
				"json",
				"--out",
				"nested/manifest.json",
			]);
			assert.equal(write.code, 0);

			const fresh = await runCli([
				"scan",
				root,
				"--check",
				"--format",
				"json",
				"--out",
				"nested/manifest.json",
			]);
			assert.equal(fresh.code, 0);

			const missing = await runCli([
				"scan",
				root,
				"--check",
				"--format",
				"json",
				"--out",
				"nested/other.json",
			]);
			assert.equal(missing.code, 1);
			assert.match(missing.stderr, /missing output: nested\/other\.json/);
		} finally {
			await removeTempDir(root);
		}
	});

	it("--max-files overrides config limits and rejects invalid values", async () => {
		const root = await makeTempDir("repospectra-cli-limits-");
		try {
			await writeFile(root, "package.json", JSON.stringify({ name: "limits" }));
			await writeFile(root, "src/a.js", "export const a = 1;\n");
			await writeFile(root, "src/b.js", "export const b = 1;\n");
			await writeFile(root, "src/c.js", "export const c = 1;\n");

			const tooSmall = await runCli([
				"scan",
				root,
				"--stdout",
				"--max-files",
				"2",
			]);
			assert.equal(tooSmall.code, 1);
			assert.match(tooSmall.stderr, /maxFiles limit of 2/);

			const large = await runCli([
				"scan",
				root,
				"--stdout",
				"--max-files",
				"100",
			]);
			assert.equal(large.code, 0);

			for (const value of ["0", "abc", "-1"]) {
				const invalid = await runCli([
					"scan",
					root,
					"--stdout",
					"--max-files",
					value,
				]);
				assert.equal(invalid.code, 1);
				assert.match(invalid.stderr, /--max-files requires a positive integer/);
			}

			const invalidBytes = await runCli([
				"scan",
				root,
				"--stdout",
				"--max-file-bytes",
				"nope",
			]);
			assert.equal(invalidBytes.code, 1);
			assert.match(
				invalidBytes.stderr,
				/--max-file-bytes requires a positive integer/,
			);
		} finally {
			await removeTempDir(root);
		}
	});

	it("emits predefined identity and redacted capped description without a README", async () => {
		const root = await makeTempDir("repospectra-cli-identity-");
		try {
			await writeFile(root, "notes.txt", "not a README\n");
			await writeFile(
				root,
				"repospectra.config.json",
				JSON.stringify({
					system: {
						id: "predefined-id",
						name: "Predefined Name",
						description: `Contact owner@example.com at /home/owner/app. API_KEY=topsecret-value. ${"Inventory ".repeat(40)}`,
					},
					detectors: { docs: false },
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
			assert.equal(result.stderr, "");
			const manifest = JSON.parse(result.stdout) as {
				system: { id: string; name: string; description: string | null };
				components: Array<{
					id: string;
					docs: { readme: string | null; files: string[] };
				}>;
			};
			assert.equal(manifest.system.id, "predefined-id");
			assert.equal(manifest.system.name, "Predefined Name");
			const description = manifest.system.description;
			assert.ok(description !== null);
			assert.ok(description.length <= 280);
			assert.equal(description.endsWith("…"), true);
			assert.match(description, /<email>/);
			assert.match(description, /~\/app/);
			assert.match(description, /API_KEY=\[REDACTED\]/);
			assert.equal(description.includes("owner@example.com"), false);
			assert.equal(description.includes("/home/owner"), false);
			assert.equal(description.includes("topsecret-value"), false);
			const rootComponent = manifest.components.find(
				(component) => component.id === ".",
			);
			assert.ok(rootComponent);
			assert.deepEqual(rootComponent.docs, { readme: null, files: [] });
		} finally {
			await removeTempDir(root);
		}
	});

	it("scopes collected files and components with include and ignore precedence", async () => {
		const root = await makeTempDir("repospectra-cli-scope-");
		try {
			await writeFile(
				root,
				"package.json",
				JSON.stringify({ name: "scope-root", main: "src/index.ts" }),
			);
			await writeFile(
				root,
				"pnpm-workspace.yaml",
				'packages:\n  - "packages/*"\n',
			);
			await writeFile(root, "README.md", "# Scope\n");
			await writeFile(root, "docs/guide.md", "# Guide\n");
			await writeFile(
				root,
				"packages/keep/package.json",
				JSON.stringify({ name: "@fixture/keep", main: "src/index.ts" }),
			);
			await writeFile(
				root,
				"packages/keep/src/index.ts",
				"export const kept = 1;\n",
			);
			await writeFile(
				root,
				"packages/keep/src/drop.ts",
				"export const dropped = 1;\n",
			);
			await writeFile(root, "packages/keep/README.md", "# Keep\n");
			await writeFile(
				root,
				"packages/drop/package.json",
				JSON.stringify({ name: "@fixture/drop", main: "src/index.ts" }),
			);
			await writeFile(
				root,
				"packages/drop/src/index.ts",
				"export const dropped = 1;\n",
			);
			await writeFile(
				root,
				"repospectra.config.json",
				JSON.stringify({
					include: [
						"./package.json",
						"./pnpm-workspace.yaml",
						"./README.md",
						"docs/**",
						"packages/keep/**",
					],
					ignore: [
						"README.md",
						"docs/**",
						"packages/keep/README.md",
						"packages/keep/src/drop.ts",
					],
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
			assert.equal(result.stderr, "");
			const manifest = JSON.parse(result.stdout) as {
				system: {
					languages: Array<{ name: string; files: number }>;
				};
				components: Array<{
					id: string;
					docs: { readme: string | null; files: string[] };
				}>;
			};
			assert.deepEqual(
				manifest.components.map((component) => component.id),
				[".", "packages/keep"],
			);
			assert.deepEqual(manifest.system.languages, [
				{ name: "typescript", files: 1 },
			]);
			for (const component of manifest.components) {
				assert.deepEqual(component.docs, { readme: null, files: [] });
			}
			assert.equal(result.stdout.includes("packages/drop"), false);
		} finally {
			await removeTempDir(root);
		}
	});

	it("exits 2 on invalid include and ignore glob config", async () => {
		const invalidConfigs = [
			{ include: ["/etc/passwd"] },
			{ include: ["../outside/**"] },
			{ ignore: ["!../outside"] },
			{ ignore: ["/tmp/cache/**"] },
		];
		for (const config of invalidConfigs) {
			const root = await makeTempDir("repospectra-cli-glob-");
			try {
				await writeFile(
					root,
					"repospectra.config.json",
					JSON.stringify(config),
				);
				const result = await runCli(["scan", root, "--stdout"]);
				assert.equal(result.code, 2);
				assert.equal(result.stdout, "");
				assert.match(result.stderr, /Invalid config/);
			} finally {
				await removeTempDir(root);
			}
		}
	});

	it("--strict omits low-confidence heuristic routes", async () => {
		const fullMonorepo = path.join(
			repoRoot,
			"tests",
			"fixtures",
			"node-full-monorepo",
		);
		const result = await runCli([
			"scan",
			fullMonorepo,
			"--format",
			"json",
			"--stdout",
			"--strict",
		]);
		assert.equal(result.code, 0);
		assert.equal(result.stderr, "");
		const manifest = JSON.parse(result.stdout) as {
			components: Array<{
				id: string;
				routes: Array<{ path: string; confidence: string }>;
			}>;
		};
		const server = manifest.components.find(
			(component) => component.id === "apps/server",
		);
		assert.ok(server);
		assert.deepEqual(
			server.routes.map((route) => route.path),
			["/api/health", "/api/items"],
		);
	});
});

describe("init", () => {
	it("writes a default config that loads", async () => {
		const root = await makeTempDir("repospectra-init-");
		try {
			const result = await runCli(["init", root]);
			assert.equal(result.code, 0);
			assert.match(result.stdout, /wrote .*repospectra\.config\.json/);

			const text = await fs.readFile(path.join(root, CONFIG_FILENAME), "utf8");
			assert.deepEqual(JSON.parse(text), createDefaultConfig());
			assert.equal(text.endsWith("\n"), true);

			const config = await loadConfig({ scanRoot: root });
			assert.equal(config.configPath, path.join(root, CONFIG_FILENAME));
			assert.deepEqual(config.output.files, createDefaultConfig().output.files);
		} finally {
			await removeTempDir(root);
		}
	});

	it("refuses to overwrite without --force and overwrites with --force", async () => {
		const root = await makeTempDir("repospectra-init-force-");
		try {
			const first = await runCli(["init", root]);
			assert.equal(first.code, 0);

			const marker = '{"system":{"id":"marker"}}\n';
			await fs.writeFile(path.join(root, CONFIG_FILENAME), marker, "utf8");

			const second = await runCli(["init", root]);
			assert.equal(second.code, 1);
			assert.match(second.stderr, /already exists; use --force/);
			assert.equal(
				await fs.readFile(path.join(root, CONFIG_FILENAME), "utf8"),
				marker,
			);

			const forced = await runCli(["init", root, "--force"]);
			assert.equal(forced.code, 0);
			const text = await fs.readFile(path.join(root, CONFIG_FILENAME), "utf8");
			assert.deepEqual(JSON.parse(text), createDefaultConfig());
		} finally {
			await removeTempDir(root);
		}
	});

	it("exits 1 on unknown options and missing directories", async () => {
		const root = await makeTempDir("repospectra-init-errors-");
		try {
			const unknown = await runCli(["init", root, "--bogus"]);
			assert.equal(unknown.code, 1);
			assert.match(unknown.stderr, /unknown option "--bogus"/);

			const missing = await runCli(["init", path.join(root, "does-not-exist")]);
			assert.equal(missing.code, 1);
			assert.match(missing.stderr, /cannot init/);
		} finally {
			await removeTempDir(root);
		}
	});
});

describe("validate", () => {
	it("accepts a manifest produced by scan", async () => {
		const root = await makeTempDir("repospectra-validate-ok-");
		try {
			const scan = await runCli([
				"scan",
				monorepoFixture,
				"--format",
				"json",
				"--stdout",
			]);
			assert.equal(scan.code, 0);
			const manifestPath = path.join(root, "manifest.json");
			await fs.writeFile(manifestPath, scan.stdout, "utf8");

			const result = await runCli(["validate", manifestPath]);
			assert.equal(result.code, 0);
			assert.match(result.stdout, /is a valid manifest/);
			assert.equal(result.stderr, "");
		} finally {
			await removeTempDir(root);
		}
	});

	it("exits 2 on malformed JSON", async () => {
		const root = await makeTempDir("repospectra-validate-json-");
		try {
			const manifestPath = path.join(root, "manifest.json");
			await fs.writeFile(manifestPath, "{", "utf8");
			const result = await runCli(["validate", manifestPath]);
			assert.equal(result.code, 2);
			assert.match(result.stderr, /invalid JSON/);
		} finally {
			await removeTempDir(root);
		}
	});

	it("exits 2 on schema violations, dangling edges, and config files", async () => {
		const root = await makeTempDir("repospectra-validate-invalid-");
		try {
			const scan = await runCli([
				"scan",
				monorepoFixture,
				"--format",
				"json",
				"--stdout",
			]);
			const manifest = JSON.parse(scan.stdout) as Record<string, unknown>;

			const unknownKey = { ...manifest, extra: true };
			const unknownPath = path.join(root, "unknown.json");
			await fs.writeFile(unknownPath, JSON.stringify(unknownKey), "utf8");
			const unknown = await runCli(["validate", unknownPath]);
			assert.equal(unknown.code, 2);
			assert.match(unknown.stderr, /invalid manifest/);

			const dangling = {
				...manifest,
				graph: {
					edges: [{ from: ".", to: "missing", type: "workspace" }],
				},
			};
			const danglingPath = path.join(root, "dangling.json");
			await fs.writeFile(danglingPath, JSON.stringify(dangling), "utf8");
			const danglingResult = await runCli(["validate", danglingPath]);
			assert.equal(danglingResult.code, 2);
			assert.match(danglingResult.stderr, /dangling edge/);

			const configPath = path.join(root, "config.json");
			await fs.writeFile(
				configPath,
				JSON.stringify({ output: { dir: "." } }),
				"utf8",
			);
			const configResult = await runCli(["validate", configPath]);
			assert.equal(configResult.code, 2);
			assert.match(configResult.stderr, /invalid manifest/);
		} finally {
			await removeTempDir(root);
		}
	});

	it("exits 2 on a missing file and 1 without an argument", async () => {
		const root = await makeTempDir("repospectra-validate-missing-");
		try {
			const missing = await runCli(["validate", path.join(root, "nope.json")]);
			assert.equal(missing.code, 2);
			assert.match(missing.stderr, /cannot read manifest/);

			const noArg = await runCli(["validate"]);
			assert.equal(noArg.code, 1);
			assert.match(noArg.stderr, /requires a manifest file/);
		} finally {
			await removeTempDir(root);
		}
	});
});
