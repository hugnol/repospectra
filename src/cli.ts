#!/usr/bin/env node

import fs from "node:fs/promises";
import path from "node:path";
import {
	assertKnownFormats,
	CONFIG_FILENAME,
	ConfigError,
	createDefaultConfig,
	loadConfig,
	type ResolvedConfig,
	resolveOutputPath,
} from "./config.ts";
import { createFileIndex } from "./detect/files.ts";
import { createGitClient } from "./detect/git.ts";
import { runDetection } from "./detect/pipeline.ts";
import type { DetectorContext } from "./detect/registry.ts";
import {
	HookError,
	installPreCommitHook,
	uninstallPreCommitHook,
} from "./hooks.ts";
import { auditManifest, MAX_AUDIT_FINDINGS } from "./manifest/audit.ts";
import { buildManifest } from "./manifest/builder.ts";
import type { Manifest } from "./manifest/schema.ts";
import {
	ManifestValidationError,
	validateManifest,
} from "./manifest/validate.ts";
import { getRenderer, listFormats } from "./render/index.ts";
import {
	applyStackSelection,
	parseStackList,
	type StackSelection,
} from "./stacks.ts";
import { PathOutsideRootError, resolveInsideRoot } from "./util/paths.ts";
import { redact } from "./util/redact.ts";

const VERSION = "0.2.0";

const HELP = `repospectra ${VERSION}

Usage:
  repospectra scan [dir] [options]
  repospectra init [dir] [--stack <list>] [--force]
  repospectra hook install [dir] [--force]
  repospectra hook uninstall [dir]
  repospectra validate <file> [--audit]
  repospectra --version
  repospectra --help

Commands:
  scan      Scan a repository and write the manifest (JSON + Markdown by default)
  init      Create a default repospectra.config.json
  hook      Install or remove a managed pre-commit hook
  validate  Validate a manifest file (exit 2 on invalid input)

Global options:
  -h, --help            Show this help
  -v, --version         Show version

Validate options:
  --audit               Report suspected leaks (JSON paths + rule IDs only,
                        never values); exit 1 on findings, 2 on invalid input

Scan options:
  --config <file>       Config file (default: repospectra.config.json in scan root)
  --format <list>       Comma-separated output formats, in output order
                        (default: the config's output files)
  --stack <list>        Ecosystem stacks to scan (all, node, java, python, go, rust);
                        repeatable or comma-separated; overrides ecosystem flags
  --out <path>          Write one format to a single path, relative to the scan root
  --stdout              Print rendered output to stdout and skip all file writes
  --timestamp           Include generatedAt in the manifest
  --check               Compare rendered output with files on disk; never writes
  --strict              Omit low-confidence heuristic findings (routes, env names)
  --max-files <n>       Override the maximum file count for this run
  --max-file-bytes <n>  Override the maximum file size for this run

Init options:
  --stack <list>        Enable only the selected ecosystem stacks (default: all)
  --force               Overwrite an existing config file

Hook options:
  --force               Overwrite an existing non-managed pre-commit hook (install only)

Exit codes:
  0 success
  1 fatal scan/render/usage error, stale --check, audit findings, or init
    refusing to overwrite
  2 invalid config, unknown format, or invalid manifest`;

class UsageError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "UsageError";
	}
}

interface ScanOptions {
	dir?: string;
	config?: string;
	formats?: string[];
	stacks?: StackSelection;
	out?: string;
	stdout: boolean;
	timestamp: boolean;
	strict: boolean;
	check: boolean;
	maxFiles?: number;
	maxFileBytes?: number;
	help: boolean;
}

interface InitOptions {
	dir?: string;
	stacks?: StackSelection;
	force: boolean;
	help: boolean;
}

interface HookOptions {
	action?: "install" | "uninstall";
	dir?: string;
	force: boolean;
	help: boolean;
}

interface ValidateOptions {
	file?: string;
	audit: boolean;
	help: boolean;
}

function parsePositiveInteger(value: string, flag: string): number {
	if (!/^\d+$/.test(value)) {
		throw new UsageError(`${flag} requires a positive integer, got "${value}"`);
	}
	const parsed = Number(value);
	if (!Number.isSafeInteger(parsed) || parsed <= 0) {
		throw new UsageError(`${flag} requires a positive integer, got "${value}"`);
	}
	return parsed;
}

function parseFormatList(value: string): string[] {
	const formats = value
		.split(",")
		.map((format) => format.trim())
		.filter((format) => format.length > 0);
	if (formats.length === 0) {
		throw new UsageError("--format requires at least one format name");
	}
	return formats;
}

function parseStackValues(
	values: readonly string[],
): StackSelection | undefined {
	if (values.length === 0) {
		return undefined;
	}
	try {
		return parseStackList(values);
	} catch (error) {
		throw new UsageError(message(error));
	}
}

function parseScanArgs(args: readonly string[]): ScanOptions {
	const options: ScanOptions = {
		stdout: false,
		timestamp: false,
		strict: false,
		check: false,
		help: false,
	};
	const positionals: string[] = [];
	const formats: string[] = [];
	const stackValues: string[] = [];

	for (let index = 0; index < args.length; index += 1) {
		const argument = args[index];
		if (argument === undefined) {
			continue;
		}
		if (argument === "--") {
			positionals.push(...args.slice(index + 1));
			break;
		}
		if (argument === "--help" || argument === "-h") {
			options.help = true;
			continue;
		}
		if (argument === "--stdout") {
			options.stdout = true;
			continue;
		}
		if (argument === "--timestamp") {
			options.timestamp = true;
			continue;
		}
		if (argument === "--strict") {
			options.strict = true;
			continue;
		}
		if (argument === "--check") {
			options.check = true;
			continue;
		}
		if (argument === "--config") {
			const value = args[index + 1];
			if (value === undefined) {
				throw new UsageError("--config requires a file path");
			}
			options.config = value;
			index += 1;
			continue;
		}
		if (argument === "--out") {
			const value = args[index + 1];
			if (value === undefined) {
				throw new UsageError("--out requires a file path");
			}
			options.out = value;
			index += 1;
			continue;
		}
		if (argument === "--format") {
			const value = args[index + 1];
			if (value === undefined) {
				throw new UsageError("--format requires a comma-separated list");
			}
			formats.push(...parseFormatList(value));
			index += 1;
			continue;
		}
		if (argument === "--stack") {
			const value = args[index + 1];
			if (value === undefined) {
				throw new UsageError("--stack requires a comma-separated list");
			}
			stackValues.push(value);
			index += 1;
			continue;
		}
		if (argument === "--max-files") {
			const value = args[index + 1];
			if (value === undefined) {
				throw new UsageError("--max-files requires a positive integer");
			}
			options.maxFiles = parsePositiveInteger(value, "--max-files");
			index += 1;
			continue;
		}
		if (argument === "--max-file-bytes") {
			const value = args[index + 1];
			if (value === undefined) {
				throw new UsageError("--max-file-bytes requires a positive integer");
			}
			options.maxFileBytes = parsePositiveInteger(value, "--max-file-bytes");
			index += 1;
			continue;
		}
		if (argument.startsWith("-")) {
			throw new UsageError(`unknown option "${argument}" for scan`);
		}
		positionals.push(argument);
	}

	if (positionals.length > 1) {
		throw new UsageError("scan accepts at most one directory");
	}
	options.dir = positionals[0];
	if (formats.length > 0) {
		options.formats = [...new Set(formats)];
	}
	options.stacks = parseStackValues(stackValues);
	if (options.stdout && options.check) {
		throw new UsageError("--stdout cannot be combined with --check");
	}
	if (options.stdout && options.out !== undefined) {
		throw new UsageError("--stdout cannot be combined with --out");
	}
	return options;
}

function parseInitArgs(args: readonly string[]): InitOptions {
	const options: InitOptions = { force: false, help: false };
	const positionals: string[] = [];
	const stackValues: string[] = [];

	for (let index = 0; index < args.length; index += 1) {
		const argument = args[index];
		if (argument === undefined) {
			continue;
		}
		if (argument === "--") {
			positionals.push(...args.slice(index + 1));
			break;
		}
		if (argument === "--help" || argument === "-h") {
			options.help = true;
			continue;
		}
		if (argument === "--force") {
			options.force = true;
			continue;
		}
		if (argument === "--stack") {
			const value = args[index + 1];
			if (value === undefined) {
				throw new UsageError("--stack requires a comma-separated list");
			}
			stackValues.push(value);
			index += 1;
			continue;
		}
		if (argument.startsWith("-")) {
			throw new UsageError(`unknown option "${argument}" for init`);
		}
		positionals.push(argument);
	}

	if (positionals.length > 1) {
		throw new UsageError("init accepts at most one directory");
	}
	options.dir = positionals[0];
	options.stacks = parseStackValues(stackValues);
	return options;
}

function parseHookArgs(args: readonly string[]): HookOptions {
	const options: HookOptions = { force: false, help: false };
	const positionals: string[] = [];

	for (let index = 0; index < args.length; index += 1) {
		const argument = args[index];
		if (argument === undefined) {
			continue;
		}
		if (argument === "--") {
			positionals.push(...args.slice(index + 1));
			break;
		}
		if (argument === "--help" || argument === "-h") {
			options.help = true;
			continue;
		}
		if (argument === "--force") {
			options.force = true;
			continue;
		}
		if (argument.startsWith("-")) {
			throw new UsageError(`unknown option "${argument}" for hook`);
		}
		positionals.push(argument);
	}

	if (options.help) {
		return options;
	}
	if (positionals.length === 0) {
		throw new UsageError("hook requires a subcommand: install or uninstall");
	}
	if (positionals.length > 2) {
		throw new UsageError("hook accepts a subcommand and at most one directory");
	}
	const [action, dir] = positionals;
	if (action !== "install" && action !== "uninstall") {
		throw new UsageError(
			`unknown hook subcommand "${action ?? ""}"; expected install or uninstall`,
		);
	}
	if (action === "uninstall" && options.force) {
		throw new UsageError("--force is only valid with hook install");
	}
	options.action = action;
	options.dir = dir;
	return options;
}

function parseValidateArgs(args: readonly string[]): ValidateOptions {
	const options: ValidateOptions = { audit: false, help: false };
	const positionals: string[] = [];

	for (let index = 0; index < args.length; index += 1) {
		const argument = args[index];
		if (argument === undefined) {
			continue;
		}
		if (argument === "--") {
			positionals.push(...args.slice(index + 1));
			break;
		}
		if (argument === "--help" || argument === "-h") {
			options.help = true;
			continue;
		}
		if (argument === "--audit") {
			options.audit = true;
			continue;
		}
		if (argument.startsWith("-")) {
			throw new UsageError(`unknown option "${argument}" for validate`);
		}
		positionals.push(argument);
	}

	if (options.help) {
		return options;
	}
	if (positionals.length === 0) {
		throw new UsageError("validate requires a manifest file");
	}
	if (positionals.length > 1) {
		throw new UsageError("validate accepts exactly one manifest file");
	}
	options.file = positionals[0];
	return options;
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function warn(text: string): void {
	process.stderr.write(`repospectra: warning: ${text}\n`);
}

async function writeOutput(target: string, content: string): Promise<void> {
	await fs.mkdir(path.dirname(target), { recursive: true });
	await fs.writeFile(target, content, "utf8");
}

function resolveScanOutputPath(
	config: ResolvedConfig,
	output: EffectiveOutput,
): string {
	try {
		return output.underOutputDir
			? resolveOutputPath(config, output.relativePath)
			: resolveInsideRoot(config.root, output.relativePath);
	} catch (error) {
		if (error instanceof PathOutsideRootError) {
			throw new UsageError(error.message);
		}
		throw error;
	}
}

function applyStrictFilter(manifest: Manifest): Manifest {
	const isLowConfidenceHeuristic = (item: {
		basis: string;
		confidence?: string;
	}): boolean => item.basis === "heuristic" && item.confidence === "low";

	return {
		...manifest,
		components: manifest.components.map((component) => ({
			...component,
			routes: component.routes.filter(
				(route) => !isLowConfidenceHeuristic(route),
			),
			env: component.env.filter((envVar) => !isLowConfidenceHeuristic(envVar)),
		})),
	};
}

function renderFormat(manifest: Manifest, format: string): string {
	const renderer = getRenderer(format);
	if (renderer === undefined) {
		throw new ConfigError(
			`Unknown output format "${format}". Registered formats: ${listFormats().join(", ")}.`,
		);
	}
	return renderer.render(manifest);
}

interface EffectiveOutput {
	format: string;
	relativePath: string;
	/** Paths from config/--format sit under `output.dir`; `--out` is scan-root relative. */
	underOutputDir: boolean;
}

/**
 * Resolve which files a scan will produce.
 *
 * - With `--format`, requested formats keep their request order; the path is
 *   the configured path for that format when one exists, else the renderer's
 *   default filename under `output.dir`.
 * - Without `--format`, the config's output files are used in config order
 *   (JSON then Markdown under the default config).
 */
function resolveEffectiveOutputs(
	config: ResolvedConfig,
	requestedFormats: readonly string[] | undefined,
): EffectiveOutput[] {
	if (requestedFormats === undefined) {
		return config.output.files.map((file) => ({
			format: file.format,
			relativePath: file.path,
			underOutputDir: true,
		}));
	}

	const registered = new Set(listFormats());
	for (const format of requestedFormats) {
		if (!registered.has(format)) {
			throw new ConfigError(
				`Unknown output format "${format}". Registered formats: ${listFormats().join(", ")}.`,
			);
		}
	}

	const outputs = requestedFormats.map((format) => {
		const configured = config.output.files.find(
			(file) => file.format === format,
		);
		const renderer = getRenderer(format);
		const relativePath =
			configured?.path ?? `repospectra${renderer?.extension ?? ""}`;
		return { format, relativePath, underOutputDir: true };
	});

	const seen = new Map<string, string>();
	for (const output of outputs) {
		const existing = seen.get(output.relativePath);
		if (existing !== undefined) {
			throw new ConfigError(
				`Output path "${output.relativePath}" is used by both "${existing}" and "${output.format}".`,
			);
		}
		seen.set(output.relativePath, output.format);
	}
	return outputs;
}

async function fileExists(target: string): Promise<boolean> {
	try {
		await fs.stat(target);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return false;
		}
		throw error;
	}
}

async function executeScan(options: ScanOptions): Promise<number> {
	const requestedRoot = path.resolve(options.dir ?? ".");
	let root: string;
	try {
		const stats = await fs.stat(requestedRoot);
		if (!stats.isDirectory()) {
			throw new Error("not a directory");
		}
		root = await fs.realpath(requestedRoot);
	} catch (error) {
		throw new Error(`cannot scan ${requestedRoot}: ${message(error)}`);
	}

	const loaded = await loadConfig({
		scanRoot: root,
		configPath: options.config,
		cwd: process.cwd(),
	});
	assertKnownFormats(loaded, listFormats());
	const config: ResolvedConfig = {
		...loaded,
		detectors:
			options.stacks === undefined
				? loaded.detectors
				: applyStackSelection(loaded.detectors, options.stacks),
		limits: {
			maxFiles: options.maxFiles ?? loaded.limits.maxFiles,
			maxFileBytes: options.maxFileBytes ?? loaded.limits.maxFileBytes,
		},
	};

	let outputs = resolveEffectiveOutputs(config, options.formats);
	if (options.out !== undefined) {
		if (outputs.length !== 1) {
			throw new UsageError(
				`--out requires exactly one output format; ${outputs.length} are selected (${outputs.map((output) => output.format).join(", ")}). Use --format to select one.`,
			);
		}
		const selected = outputs[0];
		if (selected === undefined) {
			throw new UsageError("--out requires exactly one output format");
		}
		outputs = [
			{
				format: selected.format,
				relativePath: options.out,
				underOutputDir: false,
			},
		];
	}

	const files = await createFileIndex({
		root,
		include: config.include,
		ignore: config.ignore,
		limits: config.limits,
	});
	const gitClient = createGitClient(root);
	const git = await gitClient.getMetadata();

	const context: DetectorContext = {
		root,
		files,
		git: gitClient,
		read: (relativePath: string) => files.readText(relativePath),
		readJson: <T = unknown>(relativePath: string) =>
			files.readJson<T>(relativePath),
		warn,
		redact,
		limits: config.limits,
		detectors: config.detectors,
	};

	const detection = await runDetection(context);

	let manifest = buildManifest({
		root,
		git,
		config,
		files,
		components: detection.components,
		edges: detection.edges,
		systemHints: detection.system,
		generator: { name: "repospectra", version: VERSION },
		...(options.timestamp ? { generatedAt: new Date().toISOString() } : {}),
	});
	if (options.strict) {
		manifest = applyStrictFilter(manifest);
	}

	if (options.check) {
		const stale: Array<{ relativePath: string; missing: boolean }> = [];
		for (const output of outputs) {
			const target = resolveScanOutputPath(config, output);
			const expected = renderFormat(manifest, output.format);
			let actual: string | null = null;
			try {
				actual = await fs.readFile(target, "utf8");
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
					throw error;
				}
			}
			if (actual === null) {
				stale.push({ relativePath: output.relativePath, missing: true });
			} else if (actual !== expected) {
				stale.push({ relativePath: output.relativePath, missing: false });
			}
		}
		if (stale.length > 0) {
			for (const item of stale) {
				process.stderr.write(
					`repospectra: ${item.missing ? "missing" : "stale"} output: ${item.relativePath}\n`,
				);
			}
			return 1;
		}
		return 0;
	}

	if (options.stdout) {
		for (const output of outputs) {
			process.stdout.write(renderFormat(manifest, output.format));
		}
		return 0;
	}

	for (const output of outputs) {
		const target = resolveScanOutputPath(config, output);
		await writeOutput(target, renderFormat(manifest, output.format));
	}
	return 0;
}

async function runScan(args: readonly string[]): Promise<number> {
	let options: ScanOptions;
	try {
		options = parseScanArgs(args);
	} catch (error) {
		process.stderr.write(`repospectra: ${message(error)}\n`);
		return 1;
	}
	if (options.help) {
		process.stdout.write(`${HELP}\n`);
		return 0;
	}

	try {
		return await executeScan(options);
	} catch (error) {
		process.stderr.write(`repospectra: ${message(error)}\n`);
		if (error instanceof ConfigError) {
			return 2;
		}
		return 1;
	}
}

async function runInit(args: readonly string[]): Promise<number> {
	let options: InitOptions;
	try {
		options = parseInitArgs(args);
	} catch (error) {
		process.stderr.write(`repospectra: ${message(error)}\n`);
		return 1;
	}
	if (options.help) {
		process.stdout.write(`${HELP}\n`);
		return 0;
	}

	const requested = path.resolve(options.dir ?? ".");
	let root: string;
	try {
		const stats = await fs.stat(requested);
		if (!stats.isDirectory()) {
			throw new Error("not a directory");
		}
		root = await fs.realpath(requested);
	} catch (error) {
		process.stderr.write(
			`repospectra: cannot init ${requested}: ${message(error)}\n`,
		);
		return 1;
	}

	const target = path.join(root, CONFIG_FILENAME);
	const displayPath = path.relative(process.cwd(), target) || CONFIG_FILENAME;
	if (!options.force && (await fileExists(target))) {
		process.stderr.write(
			`repospectra: ${displayPath} already exists; use --force to overwrite\n`,
		);
		return 1;
	}

	try {
		await fs.writeFile(
			target,
			`${JSON.stringify(
				createDefaultConfig(options.stacks ?? "all"),
				null,
				2,
			)}\n`,
			"utf8",
		);
	} catch (error) {
		process.stderr.write(
			`repospectra: cannot write ${displayPath}: ${message(error)}\n`,
		);
		return 1;
	}
	process.stdout.write(`repospectra: wrote ${displayPath}\n`);
	return 0;
}

async function runHook(args: readonly string[]): Promise<number> {
	let options: HookOptions;
	try {
		options = parseHookArgs(args);
	} catch (error) {
		process.stderr.write(`repospectra: ${message(error)}\n`);
		return 1;
	}
	if (options.help) {
		process.stdout.write(`${HELP}\n`);
		return 0;
	}
	const action = options.action;
	if (action === undefined) {
		process.stderr.write(
			"repospectra: hook requires a subcommand: install or uninstall\n",
		);
		return 1;
	}

	const requested = path.resolve(options.dir ?? ".");
	let root: string;
	try {
		const stats = await fs.stat(requested);
		if (!stats.isDirectory()) {
			throw new Error("not a directory");
		}
		root = await fs.realpath(requested);
	} catch (error) {
		process.stderr.write(
			`repospectra: cannot resolve ${requested}: ${message(error)}\n`,
		);
		return 1;
	}

	try {
		const result =
			action === "install"
				? await installPreCommitHook(root, { force: options.force })
				: await uninstallPreCommitHook(root);
		const displayPath =
			path.relative(process.cwd(), result.hookPath) || result.hookPath;
		if (action === "install") {
			process.stdout.write(
				`repospectra: installed pre-commit hook at ${displayPath}\n`,
			);
		} else if (result.removed) {
			process.stdout.write(
				`repospectra: removed pre-commit hook at ${displayPath}\n`,
			);
		} else {
			process.stdout.write(
				`repospectra: no pre-commit hook to remove at ${displayPath}\n`,
			);
		}
		return 0;
	} catch (error) {
		process.stderr.write(`repospectra: ${message(error)}\n`);
		if (error instanceof HookError) {
			return 1;
		}
		return 1;
	}
}

async function runValidate(args: readonly string[]): Promise<number> {
	let options: ValidateOptions;
	try {
		options = parseValidateArgs(args);
	} catch (error) {
		process.stderr.write(`repospectra: ${message(error)}\n`);
		return 1;
	}
	if (options.help) {
		process.stdout.write(`${HELP}\n`);
		return 0;
	}

	const file = options.file;
	if (file === undefined) {
		process.stderr.write("repospectra: validate requires a manifest file\n");
		return 1;
	}

	const target = path.resolve(process.cwd(), file);
	let text: string;
	try {
		text = await fs.readFile(target, "utf8");
	} catch (error) {
		process.stderr.write(
			`repospectra: cannot read manifest ${file}: ${message(error)}\n`,
		);
		return 2;
	}

	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch (error) {
		process.stderr.write(
			`repospectra: invalid JSON in ${file}: ${message(error)}\n`,
		);
		return 2;
	}

	try {
		const manifest = validateManifest(raw);
		if (options.audit) {
			const findings = auditManifest(manifest);
			if (findings.length > 0) {
				const capped =
					findings.length >= MAX_AUDIT_FINDINGS
						? ` (capped at ${MAX_AUDIT_FINDINGS} findings; some may be omitted)`
						: "";
				process.stderr.write(
					`repospectra: audit found ${findings.length} suspected leak(s) in ${file}${capped}:\n`,
				);
				for (const finding of findings) {
					process.stderr.write(`  - ${finding.path}: ${finding.rule}\n`);
				}
				return 1;
			}
			process.stdout.write(
				`repospectra: ${file} is a valid manifest (schemaVersion ${manifest.schemaVersion}) and the audit found no suspected leaks.\n`,
			);
			return 0;
		}
		process.stdout.write(
			`repospectra: ${file} is a valid manifest (schemaVersion ${manifest.schemaVersion}).\n`,
		);
		return 0;
	} catch (error) {
		if (error instanceof ManifestValidationError) {
			process.stderr.write(`repospectra: invalid manifest ${file}:\n`);
			for (const validationIssue of error.issues) {
				process.stderr.write(
					`  - ${validationIssue.path}: ${validationIssue.message}\n`,
				);
			}
			return 2;
		}
		throw error;
	}
}

async function main(argv: string[]): Promise<number> {
	const [command, ...rest] = argv;

	if (command === undefined) {
		process.stdout.write(`${HELP}\n`);
		return 1;
	}

	if (command === "--help" || command === "-h" || command === "help") {
		process.stdout.write(`${HELP}\n`);
		return 0;
	}

	if (command === "--version" || command === "-v") {
		process.stdout.write(`${VERSION}\n`);
		return 0;
	}

	if (command === "scan") {
		return runScan(rest);
	}

	if (command === "init") {
		return runInit(rest);
	}

	if (command === "hook") {
		return runHook(rest);
	}

	if (command === "validate") {
		return runValidate(rest);
	}

	process.stderr.write(
		`repospectra: unknown command "${command}"\n\n${HELP}\n`,
	);
	return 1;
}

process.exitCode = await main(process.argv.slice(2));
