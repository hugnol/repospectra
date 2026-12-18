import { execFile } from "node:child_process";

const GIT_MAX_BUFFER = 1024 * 1024;

export interface GitMetadata {
	type: "git";
	remote: string | null;
	head: string;
	branch: string | null;
}

/**
 * Injectable git access. `getMetadata` returns `null` when the directory is
 * not a git working tree (or has no commits yet) and never throws for that
 * case. No network commands are ever run.
 */
export interface GitClient {
	getMetadata(): Promise<GitMetadata | null>;
}

function runGit(root: string, args: readonly string[]): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(
			"git",
			[...args],
			{
				cwd: root,
				env: { ...process.env, LC_ALL: "C" },
				encoding: "utf8",
				maxBuffer: GIT_MAX_BUFFER,
			},
			(error, stdout) => {
				if (error) {
					reject(error);
					return;
				}
				resolve(stdout.trim());
			},
		);
	});
}

function stripUserInfo(value: string): string {
	const slash = value.indexOf("/");
	const authority = slash === -1 ? value : value.slice(0, slash);
	const at = authority.lastIndexOf("@");
	if (at === -1) {
		return value;
	}
	const host = authority.slice(at + 1);
	return slash === -1 ? host : `${host}${value.slice(slash)}`;
}

/**
 * Normalize a git remote URL to `host/owner/repo`:
 * strips protocol, `user@` credentials, scp-style `:`, `.git`, and slashes.
 */
export function normalizeRemote(remote: string | null): string | null {
	if (remote === null) {
		return null;
	}
	let value = remote.trim();
	if (value.length === 0) {
		return null;
	}

	const scheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.exec(value);
	if (scheme !== null) {
		value = stripUserInfo(value.slice(scheme[0].length));
	} else {
		const scp = /^(?:[^@/]+@)?([^:/]+):(.+)$/.exec(value);
		if (scp !== null && scp[1] !== undefined && scp[2] !== undefined) {
			value = `${scp[1]}/${scp[2]}`;
		}
		value = stripUserInfo(value);
	}

	value = value
		.replace(/\/+$/, "")
		.replace(/\.git$/i, "")
		.replace(/\/+$/, "")
		.replace(/^\/+/, "");

	return value.length > 0 ? value : null;
}

export function createGitClient(root: string): GitClient {
	return {
		async getMetadata(): Promise<GitMetadata | null> {
			try {
				const inside = await runGit(root, [
					"rev-parse",
					"--is-inside-work-tree",
				]);
				if (inside !== "true") {
					return null;
				}
				const head = await runGit(root, ["rev-parse", "HEAD"]);
				if (head.length === 0) {
					return null;
				}
				const branchRaw = await runGit(root, [
					"rev-parse",
					"--abbrev-ref",
					"HEAD",
				]);
				const branch =
					branchRaw === "HEAD" || branchRaw.length === 0 ? null : branchRaw;
				let remote: string | null = null;
				try {
					const url = await runGit(root, ["remote", "get-url", "origin"]);
					remote = normalizeRemote(url);
				} catch {
					remote = null;
				}
				return { type: "git", remote, head, branch };
			} catch {
				return null;
			}
		},
	};
}
