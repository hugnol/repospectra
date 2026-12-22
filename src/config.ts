import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { applyStackSelection, type StackSelection } from "./stacks.ts";
import { globPatternError } from "./util/glob.ts";
import { DEFAULT_LIMITS, type ScanLimits } from "./util/limits.ts";
import { PathOutsideRootError, resolveInsideRoot } from "./util/paths.ts";

export const CONFIG_FILENAME = "repospectra.config.json";

export const DETECTOR_NAMES = [
	"node",
	"java",
	"python",
	"airflow",
	"go",
	"rust",
	"routes",
	"database",
	"config",
	"docs",
] as const;

export type DetectorName = (typeof DETECTOR_NAMES)[number];

export interface OutputFile {
	format: string;
	path: string;
}

export interface ResolvedConfig {
	root: string;
	system: { id?: string; name?: string; description?: string };
	output: { dir: string; files: OutputFile[] };
	detectors: Record<DetectorName, boolean>;
	include: string[];
	ignore: string[];
	limits: ScanLimits;
	configPath: string | null;
}

export class ConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ConfigError";
	}
}

const OutputFileSchema = z
	.object({
		format: z.string().min(1),
		path: z.string().min(1),
	})
	.strict();

const OutputSchema = z
	.object({
		dir: z.string().min(1).optional(),
		files: z.array(OutputFileSchema).optional(),
	})
	.strict();

const SystemConfigSchema = z
	.object({
		id: z.string().min(1).optional(),
		name: z.string().min(1).optional(),
		description: z.string().min(1).optional(),
	})
	.strict();

const GlobPatternSchema = z.string().superRefine((pattern, context) => {
	const error = globPatternError(pattern);
	if (error !== null) {
		context.addIssue({
			code: "custom",
			message: `invalid glob pattern "${pattern}": ${error}`,
		});
	}
});

const DetectorsSchema = z
	.object({
		node: z.boolean().optional(),
		java: z.boolean().optional(),
		python: z.boolean().optional(),
		airflow: z.boolean().optional(),
		go: z.boolean().optional(),
		rust: z.boolean().optional(),
		routes: z.boolean().optional(),
		database: z.boolean().optional(),
		config: z.boolean().optional(),
		docs: z.boolean().optional(),
	})
	.strict();

const LimitsSchema = z
	.object({
		maxFiles: z.number().int().positive().optional(),
		maxFileBytes: z.number().int().positive().optional(),
	})
	.strict();

const ConfigSchema = z
	.object({
		system: SystemConfigSchema.optional(),
		output: OutputSchema.optional(),
		detectors: DetectorsSchema.optional(),
		include: z.array(GlobPatternSchema).optional(),
		ignore: z.array(GlobPatternSchema).optional(),
		limits: LimitsSchema.optional(),
	})
	.strict();

export interface LoadConfigOptions {
	scanRoot: string;
	configPath?: string;
	cwd?: string;
}

const DEFAULT_OUTPUT_FILES: OutputFile[] = [
	{ format: "json", path: "repospectra.json" },
	{ format: "markdown", path: "repospectra.md" },
];

/**
 * Plain default config written by `repospectra init`. It matches the config
 * schema exactly, so the generated file always loads without changes.
 */
export interface DefaultConfig {
	output: { dir: string; files: OutputFile[] };
	detectors: Record<DetectorName, boolean>;
	ignore: string[];
	limits: ScanLimits;
}

export function createDefaultConfig(
	stacks: StackSelection = "all",
): DefaultConfig {
	return {
		output: {
			dir: ".",
			files: DEFAULT_OUTPUT_FILES.map((file) => ({ ...file })),
		},
		detectors: applyStackSelection(allDetectorsEnabled(), stacks),
		ignore: [],
		limits: { ...DEFAULT_LIMITS },
	};
}

function formatIssues(error: z.ZodError): string {
	return error.issues
		.map((issue) => {
			const location = issue.path.length > 0 ? issue.path.join(".") : "(root)";
			return `${location}: ${issue.message}`;
		})
		.join("; ");
}

type ParsedConfig = Pick<
	ResolvedConfig,
	"system" | "output" | "detectors" | "include" | "ignore" | "limits"
>;

function parseConfig(raw: unknown, source: string): ParsedConfig {
	const result = ConfigSchema.safeParse(raw);
	if (!result.success) {
		throw new ConfigError(
			`Invalid config ${source}: ${formatIssues(result.error)}`,
		);
	}

	const parsed = result.data;
	const detectors: Record<DetectorName, boolean> = {
		node: parsed.detectors?.node ?? true,
		java: parsed.detectors?.java ?? true,
		python: parsed.detectors?.python ?? true,
		airflow: parsed.detectors?.airflow ?? true,
		go: parsed.detectors?.go ?? true,
		rust: parsed.detectors?.rust ?? true,
		routes: parsed.detectors?.routes ?? true,
		database: parsed.detectors?.database ?? true,
		config: parsed.detectors?.config ?? true,
		docs: parsed.detectors?.docs ?? true,
	};

	return {
		system: parsed.system ?? {},
		output: {
			dir: parsed.output?.dir ?? ".",
			files: parsed.output?.files ?? [...DEFAULT_OUTPUT_FILES],
		},
		detectors,
		include: parsed.include ?? [],
		ignore: parsed.ignore ?? [],
		limits: {
			maxFiles: parsed.limits?.maxFiles ?? DEFAULT_LIMITS.maxFiles,
			maxFileBytes: parsed.limits?.maxFileBytes ?? DEFAULT_LIMITS.maxFileBytes,
		},
	};
}

/**
 * Load `repospectra.config.json` from the scan root, or an explicit
 * `--config` path resolved against the current working directory.
 *
 * Output paths are relative to the scan root; the config path is relative to
 * the cwd. All output paths are validated to stay inside the scan root.
 */
export async function loadConfig(
	options: LoadConfigOptions,
): Promise<ResolvedConfig> {
	const scanRoot = path.resolve(options.scanRoot);
	const explicitPath =
		options.configPath === undefined
			? null
			: path.resolve(options.cwd ?? process.cwd(), options.configPath);

	const configPath = explicitPath ?? path.join(scanRoot, CONFIG_FILENAME);

	let text: string;
	try {
		text = await fs.readFile(configPath, "utf8");
	} catch (error) {
		if (explicitPath !== null) {
			throw new ConfigError(
				`Config file not found or unreadable: ${configPath}`,
			);
		}
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT") {
			return resolveConfig(scanRoot, null, {
				system: {},
				output: { dir: ".", files: [...DEFAULT_OUTPUT_FILES] },
				detectors: allDetectorsEnabled(),
				include: [],
				ignore: [],
				limits: { ...DEFAULT_LIMITS },
			});
		}
		throw new ConfigError(
			`Cannot read config ${configPath}: ${message(error)}`,
		);
	}

	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch (error) {
		throw new ConfigError(
			`Invalid JSON in config ${configPath}: ${message(error)}`,
		);
	}

	const parsed = parseConfig(raw, configPath);
	return resolveConfig(scanRoot, configPath, parsed);
}

function allDetectorsEnabled(): Record<DetectorName, boolean> {
	const detectors = {} as Record<DetectorName, boolean>;
	for (const name of DETECTOR_NAMES) {
		detectors[name] = true;
	}
	return detectors;
}

function resolveConfig(
	scanRoot: string,
	configPath: string | null,
	parsed: ReturnType<typeof parseConfig>,
): ResolvedConfig {
	try {
		resolveInsideRoot(scanRoot, parsed.output.dir);
		for (const file of parsed.output.files) {
			resolveInsideRoot(scanRoot, parsed.output.dir, file.path);
		}
	} catch (error) {
		if (error instanceof PathOutsideRootError) {
			throw new ConfigError(error.message);
		}
		throw error;
	}

	return {
		root: scanRoot,
		system: parsed.system,
		output: parsed.output,
		detectors: parsed.detectors,
		include: parsed.include,
		ignore: parsed.ignore,
		limits: parsed.limits,
		configPath,
	};
}

export function assertKnownFormats(
	config: ResolvedConfig,
	formats: readonly string[],
): void {
	const known = new Set(formats);
	for (const file of config.output.files) {
		if (!known.has(file.format)) {
			const available = formats.length > 0 ? formats.join(", ") : "(none)";
			throw new ConfigError(
				`Unknown output format "${file.format}". Registered formats: ${available}.`,
			);
		}
	}
}

export function resolveOutputPath(
	config: ResolvedConfig,
	relativePath: string,
): string {
	return resolveInsideRoot(config.root, config.output.dir, relativePath);
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
