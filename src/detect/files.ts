import { execFile } from "node:child_process";
import type { Dirent, Stats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { isDeniedPath } from "../util/deny.ts";
import { isIgnored, isIncluded } from "../util/glob.ts";
import { DEFAULT_LIMITS, type ScanLimits } from "../util/limits.ts";
import {
	isAbsolutePath,
	resolveInsideRoot,
	toPosixPath,
} from "../util/paths.ts";

const GIT_MAX_BUFFER = 64 * 1024 * 1024;

const FALLBACK_SKIP_DIRECTORIES = new Set([
	"node_modules",
	".git",
	"dist",
	"build",
	"target",
	"vendor",
	".next",
	".turbo",
	"coverage",
	".cache",
]);

const EXISTENCE_CHUNK_SIZE = 128;

export interface FileIndex {
	readonly root: string;
	readonly paths: readonly string[];
	readonly limits: ScanLimits;
	has(relativePath: string): boolean;
	/** Returns `null` for binary files (NUL bytes). */
	readText(relativePath: string): Promise<string | null>;
	readJson<T = unknown>(relativePath: string): Promise<T | null>;
}

export class FileTooLargeError extends Error {
	readonly path: string;
	readonly size: number;
	readonly limit: number;

	constructor(filePath: string, size: number, limit: number) {
		super(
			`File "${filePath}" is ${size} bytes, exceeding the ${limit}-byte limit`,
		);
		this.name = "FileTooLargeError";
		this.path = filePath;
		this.size = size;
		this.limit = limit;
	}
}

export class FileLimitError extends Error {
	readonly count: number;
	readonly limit: number;

	constructor(count: number, limit: number) {
		super(
			`Repository contains ${count} files, exceeding the maxFiles limit of ${limit}; narrow the scan with "ignore" or raise limits.maxFiles`,
		);
		this.name = "FileLimitError";
		this.count = count;
		this.limit = limit;
	}
}

/**
 * Thrown when a detector tries to read a deny-listed file (`.env`, `.npmrc`,
 * `*.pem`, credentials, etc.). This is a programming error, not a warning:
 * denying the read guarantees no secret value can leak into the manifest.
 */
export class DeniedFileError extends Error {
	readonly path: string;

	constructor(relativePath: string) {
		super(`Refusing to read deny-listed file: ${relativePath}`);
		this.name = "DeniedFileError";
		this.path = relativePath;
	}
}

export interface CreateFileIndexOptions {
	root: string;
	include?: readonly string[];
	ignore?: readonly string[];
	limits?: Partial<ScanLimits>;
}

function compareStrings(left: string, right: string): number {
	if (left < right) {
		return -1;
	}
	if (left > right) {
		return 1;
	}
	return 0;
}

function isSafeRelative(relativePath: string): boolean {
	if (relativePath.length === 0 || isAbsolutePath(relativePath)) {
		return false;
	}
	return !relativePath.split("/").includes("..");
}

function parseNulSeparated(output: string): string[] {
	return output
		.split("\0")
		.map((entry) => toPosixPath(entry))
		.filter((entry) => entry.length > 0);
}

function listGitFiles(root: string): Promise<string[]> {
	return new Promise((resolve, reject) => {
		execFile(
			"git",
			["ls-files", "-z", "-co", "--exclude-standard"],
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
				resolve(parseNulSeparated(stdout));
			},
		);
	});
}

async function walkFilesystem(root: string): Promise<string[]> {
	const results: string[] = [];

	async function visit(relativeDirectory: string): Promise<void> {
		const absoluteDirectory =
			relativeDirectory === "" ? root : path.join(root, relativeDirectory);
		let entries: Dirent[];
		try {
			entries = await fs.readdir(absoluteDirectory, {
				withFileTypes: true,
			});
		} catch {
			return;
		}
		entries.sort((left, right) => compareStrings(left.name, right.name));
		for (const entry of entries) {
			const relativePath =
				relativeDirectory === ""
					? entry.name
					: `${relativeDirectory}/${entry.name}`;
			if (entry.isSymbolicLink()) {
				// Never follow symlinks; they may point outside the scan root.
				continue;
			}
			if (entry.isDirectory()) {
				if (FALLBACK_SKIP_DIRECTORIES.has(entry.name)) {
					continue;
				}
				await visit(relativePath);
				continue;
			}
			if (entry.isFile()) {
				results.push(relativePath);
			}
		}
	}

	await visit("");
	return results;
}

async function filterExisting(
	root: string,
	paths: readonly string[],
): Promise<string[]> {
	const kept: string[] = [];
	for (let index = 0; index < paths.length; index += EXISTENCE_CHUNK_SIZE) {
		const chunk = paths.slice(index, index + EXISTENCE_CHUNK_SIZE);
		const checks = await Promise.all(
			chunk.map(async (relativePath) => {
				try {
					const stats = await fs.stat(path.join(root, relativePath));
					return stats.isFile() ? relativePath : null;
				} catch {
					return null;
				}
			}),
		);
		for (const relativePath of checks) {
			if (relativePath !== null) {
				kept.push(relativePath);
			}
		}
	}
	return kept;
}

function uniqueSafePaths(paths: readonly string[]): string[] {
	const seen = new Set<string>();
	const unique: string[] = [];
	for (const rawPath of paths) {
		const normalized = toPosixPath(rawPath).replace(/^\.\//, "");
		if (!isSafeRelative(normalized) || seen.has(normalized)) {
			continue;
		}
		seen.add(normalized);
		unique.push(normalized);
	}
	return unique;
}

/**
 * Build the file index. Uses `git ls-files` when the scan root is inside a git
 * working tree and falls back to a deny-listed recursive walk otherwise.
 */
export async function createFileIndex(
	options: CreateFileIndexOptions,
): Promise<FileIndex> {
	const root = path.resolve(options.root);
	const include = options.include ?? [];
	const ignore = options.ignore ?? [];
	const limits: ScanLimits = {
		maxFiles: options.limits?.maxFiles ?? DEFAULT_LIMITS.maxFiles,
		maxFileBytes: options.limits?.maxFileBytes ?? DEFAULT_LIMITS.maxFileBytes,
	};

	let rawPaths: string[];
	let usedGit = true;
	try {
		rawPaths = await listGitFiles(root);
	} catch {
		usedGit = false;
		rawPaths = await walkFilesystem(root);
	}

	let paths = uniqueSafePaths(rawPaths);
	if (usedGit) {
		// Tracked entries can be deleted on disk; drop anything that is gone.
		paths = await filterExisting(root, paths);
	}
	paths = paths
		.filter(
			(relativePath) =>
				isIncluded(relativePath, include) && !isIgnored(relativePath, ignore),
		)
		.sort(compareStrings);

	if (paths.length > limits.maxFiles) {
		throw new FileLimitError(paths.length, limits.maxFiles);
	}

	const pathSet = new Set(paths);

	async function readText(relativePath: string): Promise<string | null> {
		if (isDeniedPath(relativePath)) {
			throw new DeniedFileError(relativePath);
		}
		const absolutePath = resolveInsideRoot(root, relativePath);
		let stats: Stats;
		try {
			stats = await fs.lstat(absolutePath);
		} catch {
			throw new Error(`File not found: ${relativePath}`);
		}
		if (stats.isSymbolicLink()) {
			// Never follow symlinks; they may point outside the scan root.
			return null;
		}
		if (!stats.isFile()) {
			throw new Error(`Not a file: ${relativePath}`);
		}
		if (stats.size > limits.maxFileBytes) {
			throw new FileTooLargeError(
				relativePath,
				stats.size,
				limits.maxFileBytes,
			);
		}
		const buffer = await fs.readFile(absolutePath);
		if (buffer.includes(0)) {
			return null;
		}
		return buffer.toString("utf8");
	}

	async function readJson<T = unknown>(
		relativePath: string,
	): Promise<T | null> {
		const text = await readText(relativePath);
		if (text === null) {
			return null;
		}
		try {
			return JSON.parse(text) as T;
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			throw new Error(`Invalid JSON in ${relativePath}: ${detail}`);
		}
	}

	return {
		root,
		paths,
		limits,
		has: (relativePath: string) => pathSet.has(relativePath),
		readText,
		readJson,
	};
}
