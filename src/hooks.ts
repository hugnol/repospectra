import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const GIT_MAX_BUFFER = 1024 * 1024;

export const MANAGED_HOOK_MARKER = "# repospectra-managed pre-commit hook";

export class HookError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "HookError";
	}
}

export interface HookResult {
	hookPath: string;
	removed: boolean;
}

async function runGit(cwd: string, args: readonly string[]): Promise<string> {
	try {
		const { stdout } = await execFileAsync("git", [...args], {
			cwd,
			env: { ...process.env, LC_ALL: "C" },
			encoding: "utf8",
			maxBuffer: GIT_MAX_BUFFER,
		});
		return stdout.trim();
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		throw new HookError(`cannot resolve git repository: ${detail}`);
	}
}

/** Resolve the repository's actual hooks directory, honoring core.hooksPath. */
export async function resolveHooksDirectory(
	targetDir: string,
): Promise<string> {
	let inside: string;
	try {
		inside = await runGit(targetDir, ["rev-parse", "--is-inside-work-tree"]);
	} catch {
		throw new HookError(`not a git working tree: ${targetDir}`);
	}
	if (inside !== "true") {
		throw new HookError(`not a git working tree: ${targetDir}`);
	}
	const root = await runGit(targetDir, ["rev-parse", "--show-toplevel"]);
	const hooksPath = await runGit(root, ["rev-parse", "--git-path", "hooks"]);
	return path.resolve(root, hooksPath);
}

export function renderPreCommitHook(): string {
	return `#!/bin/sh
${MANAGED_HOOK_MARKER}
set -e
root=$(git rev-parse --show-toplevel) || exit 1
cd "$root" || exit 1
if [ -x "node_modules/.bin/repospectra" ]; then
  exec ./node_modules/.bin/repospectra scan . --check
fi
if command -v repospectra >/dev/null 2>&1; then
  exec repospectra scan . --check
fi
echo "repospectra: command not found; install repospectra or add it to PATH" >&2
exit 1
`;
}

export async function installPreCommitHook(
	targetDir: string,
	options: { force?: boolean } = {},
): Promise<HookResult> {
	const hooksDir = await resolveHooksDirectory(targetDir);
	const hookPath = path.join(hooksDir, "pre-commit");
	let existing: string | null = null;
	try {
		existing = await fs.readFile(hookPath, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			throw new HookError(`cannot read ${hookPath}: ${String(error)}`);
		}
	}
	if (
		existing !== null &&
		!existing.includes(MANAGED_HOOK_MARKER) &&
		options.force !== true
	) {
		throw new HookError(
			`${hookPath} already exists and is not managed by repospectra; use --force to overwrite it`,
		);
	}
	await fs.mkdir(hooksDir, { recursive: true });
	const tempPath = path.join(
		hooksDir,
		`.repospectra-pre-commit-${process.pid}.tmp`,
	);
	try {
		await fs.writeFile(tempPath, renderPreCommitHook(), {
			encoding: "utf8",
			mode: 0o755,
		});
		await fs.rename(tempPath, hookPath);
		await fs.chmod(hookPath, 0o755);
	} catch (error) {
		await fs.rm(tempPath, { force: true }).catch(() => undefined);
		throw new HookError(`cannot write ${hookPath}: ${String(error)}`);
	}
	return { hookPath, removed: false };
}

export async function uninstallPreCommitHook(
	targetDir: string,
): Promise<HookResult> {
	const hooksDir = await resolveHooksDirectory(targetDir);
	const hookPath = path.join(hooksDir, "pre-commit");
	let existing: string;
	try {
		existing = await fs.readFile(hookPath, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return { hookPath, removed: false };
		}
		throw new HookError(`cannot read ${hookPath}: ${String(error)}`);
	}
	if (!existing.includes(MANAGED_HOOK_MARKER)) {
		throw new HookError(
			`${hookPath} is not managed by repospectra; refusing to remove it`,
		);
	}
	try {
		await fs.rm(hookPath);
	} catch (error) {
		throw new HookError(`cannot remove ${hookPath}: ${String(error)}`);
	}
	return { hookPath, removed: true };
}
