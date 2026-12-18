import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { assertKnownFormats, ConfigError, loadConfig } from "../src/config.ts";
import { listFormats } from "../src/render/index.ts";
import { makeTempDir, removeTempDir, writeFile } from "./support.ts";

async function withTempConfig(
	config: string,
	run: (root: string) => Promise<void>,
): Promise<void> {
	const root = await makeTempDir("repospectra-config-");
	try {
		await writeFile(root, "repospectra.config.json", config);
		await run(root);
	} finally {
		await removeTempDir(root);
	}
}

describe("config", () => {
	it("uses JSON and Markdown defaults when no config file exists", async () => {
		const root = await makeTempDir("repospectra-config-");
		try {
			const config = await loadConfig({ scanRoot: root });
			assert.equal(config.configPath, null);
			assert.equal(config.output.dir, ".");
			assert.deepEqual(config.output.files, [
				{ format: "json", path: "repospectra.json" },
				{ format: "markdown", path: "repospectra.md" },
			]);
			assert.equal(config.ignore.length, 0);
			assert.equal(config.include.length, 0);
			assert.equal(config.limits.maxFiles, 20000);
			assert.equal(config.limits.maxFileBytes, 1048576);
			for (const enabled of Object.values(config.detectors)) {
				assert.equal(enabled, true);
			}
		} finally {
			await removeTempDir(root);
		}
	});

	it("accepts predefined system description, include, and ignore negation", async () => {
		await withTempConfig(
			JSON.stringify({
				system: {
					id: "predefined-id",
					name: "Predefined Name",
					description: "Predefined description",
				},
				include: ["package.json", "src/**"],
				ignore: ["dist/**", "!src/keep.ts"],
			}),
			async (root) => {
				const config = await loadConfig({ scanRoot: root });
				assert.deepEqual(config.system, {
					id: "predefined-id",
					name: "Predefined Name",
					description: "Predefined description",
				});
				assert.deepEqual(config.include, ["package.json", "src/**"]);
				assert.deepEqual(config.ignore, ["dist/**", "!src/keep.ts"]);
			},
		);
	});

	it("rejects absolute and parent-escaping glob patterns for include and ignore", async () => {
		const invalidCases: Array<[string, string]> = [
			["include", "/etc/passwd"],
			["include", "../outside/**"],
			["include", "src/../../outside"],
			["include", "C:\\Users\\secret"],
			["ignore", "/tmp/cache/**"],
			["ignore", "!../outside"],
			["ignore", "pkg/../..\\secret"],
		];
		for (const [field, pattern] of invalidCases) {
			await withTempConfig(
				JSON.stringify({ [field]: [pattern] }),
				async (root) => {
					await assert.rejects(
						() => loadConfig({ scanRoot: root }),
						(error: unknown) => {
							assert.ok(error instanceof ConfigError);
							assert.match(
								error.message,
								/invalid glob pattern|repository-relative|\.\./,
							);
							return true;
						},
					);
				},
			);
		}
	});

	it("rejects unknown keys", async () => {
		await withTempConfig('{"unknown": true}', async (root) => {
			await assert.rejects(
				() => loadConfig({ scanRoot: root }),
				(error: unknown) => {
					assert.ok(error instanceof ConfigError);
					assert.match(error.message, /unknown/);
					return true;
				},
			);
		});
	});

	it("rejects unknown detector names", async () => {
		await withTempConfig('{"detectors": {"ruby": true}}', async (root) => {
			await assert.rejects(() => loadConfig({ scanRoot: root }), ConfigError);
		});
	});

	it("rejects malformed JSON", async () => {
		await withTempConfig("{", async (root) => {
			await assert.rejects(
				() => loadConfig({ scanRoot: root }),
				(error: unknown) => {
					assert.ok(error instanceof ConfigError);
					assert.match(error.message, /Invalid JSON/);
					return true;
				},
			);
		});
	});

	it("rejects output paths that escape the scan root", async () => {
		const escaping = JSON.stringify({
			output: { files: [{ format: "json", path: "../escape.json" }] },
		});
		await withTempConfig(escaping, async (root) => {
			await assert.rejects(() => loadConfig({ scanRoot: root }), ConfigError);
		});

		const absolute = JSON.stringify({
			output: { dir: "/tmp", files: [{ format: "json", path: "x.json" }] },
		});
		await withTempConfig(absolute, async (root) => {
			await assert.rejects(() => loadConfig({ scanRoot: root }), ConfigError);
		});
	});

	it("resolves an explicit config path relative to cwd", async () => {
		const scanRoot = await makeTempDir("repospectra-scan-");
		const cwd = await makeTempDir("repospectra-cwd-");
		try {
			await writeFile(
				cwd,
				"custom.config.json",
				JSON.stringify({ system: { id: "custom-id" } }),
			);
			const config = await loadConfig({
				scanRoot,
				configPath: "custom.config.json",
				cwd,
			});
			assert.equal(config.system.id, "custom-id");
			assert.equal(config.configPath, path.join(cwd, "custom.config.json"));
		} finally {
			await removeTempDir(scanRoot);
			await removeTempDir(cwd);
		}
	});

	it("rejects a missing explicit config file", async () => {
		const root = await makeTempDir("repospectra-missing-");
		try {
			await assert.rejects(
				() =>
					loadConfig({
						scanRoot: root,
						configPath: "does-not-exist.json",
					}),
				ConfigError,
			);
		} finally {
			await removeTempDir(root);
		}
	});

	it("rejects unknown output formats and lists registered formats", async () => {
		await withTempConfig(
			JSON.stringify({
				output: {
					files: [{ format: "yaml", path: "repospectra.yaml" }],
				},
			}),
			async (root) => {
				const config = await loadConfig({ scanRoot: root });
				assert.throws(
					() => assertKnownFormats(config, listFormats()),
					(error: unknown) => {
						assert.ok(error instanceof ConfigError);
						assert.match(error.message, /Unknown output format "yaml"/);
						assert.match(error.message, /json/);
						return true;
					},
				);
			},
		);
	});
});
