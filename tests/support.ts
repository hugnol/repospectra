import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
);

export const cliPath = path.join(repoRoot, "src", "cli.ts");

export const allDetectors = {
	node: true,
	java: true,
	python: true,
	airflow: true,
	go: true,
	rust: true,
	routes: true,
	database: true,
	config: true,
	docs: true,
} as const;

export const fixturesDir = path.join(repoRoot, "tests", "fixtures");

const TEMP_ROOT = "/tmp/opencode";

export interface CliResult {
	code: number | null;
	stdout: string;
	stderr: string;
}

export function runCli(
	args: readonly string[],
	options: { cwd?: string } = {},
): Promise<CliResult> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [cliPath, ...args], {
			cwd: options.cwd ?? repoRoot,
			env: {
				...process.env,
				LC_ALL: "C",
				// Fixture scans must not inherit this repository's git metadata
				// (remote/HEAD), which varies across clones and breaks determinism.
				GIT_CEILING_DIRECTORIES: fixturesDir,
			},
			stdio: ["ignore", "pipe", "pipe"],
		});

		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.on("error", reject);
		child.on("close", (code) => {
			resolve({ code, stdout, stderr });
		});
	});
}

export async function makeTempDir(prefix: string): Promise<string> {
	await fs.mkdir(TEMP_ROOT, { recursive: true });
	return fs.mkdtemp(path.join(TEMP_ROOT, prefix));
}

export async function removeTempDir(directory: string): Promise<void> {
	await fs.rm(directory, { recursive: true, force: true });
}

export async function writeFile(
	root: string,
	relativePath: string,
	content: string,
): Promise<void> {
	const target = path.join(root, relativePath);
	await fs.mkdir(path.dirname(target), { recursive: true });
	await fs.writeFile(target, content, "utf8");
}
