import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import { makeTempDir, removeTempDir, runCli, writeFile } from "./support.ts";

const execFileAsync = promisify(execFile);

async function makeGitRepo(prefix: string): Promise<string> {
	const root = await makeTempDir(prefix);
	await execFileAsync("git", ["init", "-q"], { cwd: root });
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

describe("pre-commit hook command", () => {
	it("installs an executable managed hook, runs it, and uninstalls idempotently", async () => {
		const root = await makeGitRepo("repospectra-hook-install-");
		try {
			const install = await runCli(["hook", "install", root]);
			assert.equal(install.code, 0, install.stderr);
			assert.match(install.stdout, /installed pre-commit hook/);
			const hookPath = path.join(root, ".git", "hooks", "pre-commit");
			assert.equal(await exists(hookPath), true);
			const content = await fs.readFile(hookPath, "utf8");
			assert.match(content, /repospectra-managed pre-commit hook/);
			assert.match(content, /scan \. --check/);
			if (process.platform !== "win32") {
				const mode = (await fs.stat(hookPath)).mode;
				assert.notEqual(mode & 0o111, 0);
			}

			const again = await runCli(["hook", "install", root]);
			assert.equal(again.code, 0, again.stderr);

			const binDir = path.join(root, "node_modules", ".bin");
			await fs.mkdir(binDir, { recursive: true });
			const fakeCli = path.join(binDir, "repospectra");
			await fs.writeFile(
				fakeCli,
				`#!/bin/sh
printf '%s\\n' "$@" > .hook-args
exit "\${FAKE_EXIT:-0}"
`,
				{ mode: 0o755 },
			);
			const okRun = spawnSync("sh", [hookPath], {
				cwd: root,
				env: { ...process.env, FAKE_EXIT: "0" },
				encoding: "utf8",
			});
			assert.equal(okRun.status, 0, okRun.stderr);
			assert.deepEqual(
				(await fs.readFile(path.join(root, ".hook-args"), "utf8"))
					.trim()
					.split("\n"),
				["scan", ".", "--check"],
			);
			await fs.rm(path.join(root, ".hook-args"));
			const failRun = spawnSync("sh", [hookPath], {
				cwd: root,
				env: { ...process.env, FAKE_EXIT: "1" },
				encoding: "utf8",
			});
			assert.equal(failRun.status, 1);

			const uninstall = await runCli(["hook", "uninstall", root]);
			assert.equal(uninstall.code, 0, uninstall.stderr);
			assert.match(uninstall.stdout, /removed pre-commit hook/);
			assert.equal(await exists(hookPath), false);
			const againUninstall = await runCli(["hook", "uninstall", root]);
			assert.equal(againUninstall.code, 0, againUninstall.stderr);
			assert.match(againUninstall.stdout, /no pre-commit hook to remove/);
		} finally {
			await removeTempDir(root);
		}
	});

	it("refuses to overwrite or remove a user-managed hook", async () => {
		const root = await makeGitRepo("repospectra-hook-custom-");
		try {
			const hooksDir = path.join(root, ".git", "hooks");
			const hookPath = path.join(hooksDir, "pre-commit");
			await fs.mkdir(hooksDir, { recursive: true });
			await writeFile(
				root,
				".git/hooks/pre-commit",
				"#!/bin/sh\necho custom\n",
			);

			const refusedInstall = await runCli(["hook", "install", root]);
			assert.equal(refusedInstall.code, 1);
			assert.match(refusedInstall.stderr, /already exists.*--force/);
			assert.equal(
				await fs.readFile(hookPath, "utf8"),
				"#!/bin/sh\necho custom\n",
			);

			const refusedUninstall = await runCli(["hook", "uninstall", root]);
			assert.equal(refusedUninstall.code, 1);
			assert.match(refusedUninstall.stderr, /not managed by repospectra/);
			assert.equal(
				await fs.readFile(hookPath, "utf8"),
				"#!/bin/sh\necho custom\n",
			);

			const forced = await runCli(["hook", "install", root, "--force"]);
			assert.equal(forced.code, 0, forced.stderr);
			assert.match(await fs.readFile(hookPath, "utf8"), /repospectra-managed/);
		} finally {
			await removeTempDir(root);
		}
	});

	it("honors a custom core.hooksPath and rejects non-git directories", async () => {
		const root = await makeGitRepo("repospectra-hook-path-");
		try {
			await execFileAsync("git", ["config", "core.hooksPath", ".githooks"], {
				cwd: root,
			});
			const install = await runCli(["hook", "install", root]);
			assert.equal(install.code, 0, install.stderr);
			const customHook = path.join(root, ".githooks", "pre-commit");
			assert.equal(await exists(customHook), true);
			assert.match(
				await fs.readFile(customHook, "utf8"),
				/repospectra-managed/,
			);
		} finally {
			await removeTempDir(root);
		}

		const nonGit = await makeTempDir("repospectra-hook-nongit-");
		try {
			const result = await runCli(["hook", "install", nonGit]);
			assert.equal(result.code, 1);
			assert.match(result.stderr, /not a git working tree/);
			assert.equal(await exists(path.join(nonGit, ".git")), false);
		} finally {
			await removeTempDir(nonGit);
		}
	});

	it("validates hook subcommands and options", async () => {
		for (const args of [
			["hook"],
			["hook", "bogus"],
			["hook", "install", "--unknown"],
			["hook", "uninstall", "--force"],
		]) {
			const result = await runCli(args);
			assert.equal(result.code, 1, args.join(" "));
			assert.ok(result.stderr.length > 0);
		}
	});
});
