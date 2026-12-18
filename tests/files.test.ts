import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import {
	createFileIndex,
	FileLimitError,
	FileTooLargeError,
} from "../src/detect/files.ts";
import {
	fixturesDir,
	makeTempDir,
	removeTempDir,
	writeFile,
} from "./support.ts";

describe("file index", () => {
	it("falls back to the deny-listed walker outside git", async () => {
		const directory = await makeTempDir("repospectra-files-");
		const outside = await makeTempDir("repospectra-outside-");
		try {
			await writeFile(directory, "b.txt", "b");
			await writeFile(directory, "a.txt", "a");
			await writeFile(directory, "src/c.ts", "c");
			await writeFile(directory, "node_modules/x.js", "x");
			await writeFile(directory, "dist/out.js", "x");
			await writeFile(directory, ".git/config", "x");
			await writeFile(outside, "secret.txt", "secret");
			await fs.symlink(
				path.join(outside, "secret.txt"),
				path.join(directory, "escape.txt"),
			);

			const index = await createFileIndex({ root: directory });
			assert.deepEqual([...index.paths], ["a.txt", "b.txt", "src/c.ts"]);
			assert.equal(index.has("a.txt"), true);
			assert.equal(index.has("escape.txt"), false);
			assert.equal(await index.readText("escape.txt"), null);
		} finally {
			await removeTempDir(directory);
			await removeTempDir(outside);
		}
	});

	it("applies ignore globs with negation and basename matching", async () => {
		const directory = await makeTempDir("repospectra-ignore-");
		try {
			await writeFile(directory, "a.txt", "a");
			await writeFile(directory, "src/c.ts", "c");
			await writeFile(directory, "src/keep.ts", "k");
			await writeFile(directory, "nested/deep/d.log", "log");

			const index = await createFileIndex({
				root: directory,
				ignore: ["src/**", "!src/keep.ts", "*.txt", "*.log"],
			});
			assert.deepEqual([...index.paths], ["src/keep.ts"]);
		} finally {
			await removeTempDir(directory);
		}
	});

	it("applies include allowlists and lets ignore win over include", async () => {
		const directory = await makeTempDir("repospectra-include-");
		try {
			await writeFile(directory, "package.json", "{}");
			await writeFile(directory, "src/a.ts", "a");
			await writeFile(directory, "src/secret.ts", "s");
			await writeFile(directory, "docs/guide.md", "g");
			await writeFile(directory, "other.txt", "o");

			const index = await createFileIndex({
				root: directory,
				include: ["package.json", "src/**", "docs/**"],
				ignore: ["src/secret.ts", "docs/**"],
			});
			assert.deepEqual([...index.paths], ["package.json", "src/a.ts"]);
			assert.equal(index.has("src/secret.ts"), false);
			assert.equal(index.has("other.txt"), false);
		} finally {
			await removeTempDir(directory);
		}
	});

	it("treats an empty include list as all paths eligible", async () => {
		const directory = await makeTempDir("repospectra-include-empty-");
		try {
			await writeFile(directory, "a.txt", "a");
			await writeFile(directory, "src/b.ts", "b");

			const index = await createFileIndex({ root: directory, include: [] });
			assert.deepEqual([...index.paths], ["a.txt", "src/b.ts"]);
		} finally {
			await removeTempDir(directory);
		}
	});

	it("fails clearly when maxFiles is exceeded", async () => {
		const directory = await makeTempDir("repospectra-maxfiles-");
		try {
			await writeFile(directory, "a.txt", "a");
			await writeFile(directory, "b.txt", "b");
			await assert.rejects(
				() => createFileIndex({ root: directory, limits: { maxFiles: 1 } }),
				(error: unknown) => {
					assert.ok(error instanceof FileLimitError);
					assert.equal(error.count, 2);
					assert.equal(error.limit, 1);
					return true;
				},
			);
		} finally {
			await removeTempDir(directory);
		}
	});

	it("returns null for binary files and rejects oversized files", async () => {
		const directory = await makeTempDir("repospectra-read-");
		try {
			await writeFile(directory, "bin.dat", "a\u0000b");
			await writeFile(directory, "big.txt", "x".repeat(100));
			await writeFile(directory, "ok.json", '{"a":1}');

			const index = await createFileIndex({
				root: directory,
				limits: { maxFileBytes: 50 },
			});
			assert.equal(await index.readText("bin.dat"), null);
			assert.equal(await index.readJson("bin.dat"), null);
			assert.deepEqual(await index.readJson("ok.json"), { a: 1 });
			await assert.rejects(
				() => index.readText("big.txt"),
				(error: unknown) => error instanceof FileTooLargeError,
			);
		} finally {
			await removeTempDir(directory);
		}
	});

	it("lists git paths relative to a subdirectory scan root", async () => {
		const root = path.join(fixturesDir, "node-pnpm-monorepo");
		const index = await createFileIndex({ root });
		assert.ok(index.has("package.json"));
		assert.ok(index.has("apps/server/package.json"));
		assert.ok(index.has("pnpm-workspace.yaml"));
		for (const relativePath of index.paths) {
			assert.equal(relativePath.startsWith("/"), false);
			assert.equal(relativePath.includes(".."), false);
			assert.equal(relativePath.includes("\\"), false);
		}
	});
});
