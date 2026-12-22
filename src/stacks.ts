import type { DetectorName } from "./config.ts";

export const ECOSYSTEM_STACKS = [
	"node",
	"java",
	"python",
	"go",
	"rust",
] as const;

export const STACK_NAMES = ["all", ...ECOSYSTEM_STACKS] as const;

export type EcosystemStack = (typeof ECOSYSTEM_STACKS)[number];
export type StackName = (typeof STACK_NAMES)[number];
export type StackSelection = "all" | readonly EcosystemStack[];

/**
 * Parse comma-separated/repeated `--stack` values. `all` is exclusive and
 * selects every ecosystem stack; shared extractors are never changed here.
 */
export function parseStackList(values: readonly string[]): StackSelection {
	const names = values
		.flatMap((value) => value.split(","))
		.map((value) => value.trim().toLowerCase())
		.filter((value) => value.length > 0);
	if (names.length === 0) {
		throw new Error(
			`--stack requires at least one stack name (${STACK_NAMES.join(", ")})`,
		);
	}
	const unique = [...new Set(names)];
	for (const name of unique) {
		if (!(STACK_NAMES as readonly string[]).includes(name)) {
			throw new Error(
				`Unknown stack "${name}". Available stacks: ${STACK_NAMES.join(", ")}.`,
			);
		}
	}
	if (unique.includes("all")) {
		if (unique.length > 1) {
			throw new Error(
				'--stack "all" cannot be combined with individual stack names',
			);
		}
		return "all";
	}
	return unique as EcosystemStack[];
}

/**
 * Apply a stack selection to detector flags. Only ecosystem detector flags are
 * changed; shared extractors (`routes`, `database`, `config`, `docs`) keep
 * their configured values.
 */
export function applyStackSelection(
	detectors: Readonly<Record<DetectorName, boolean>>,
	selection: StackSelection,
): Record<DetectorName, boolean> {
	const selected =
		selection === "all"
			? new Set<string>(ECOSYSTEM_STACKS)
			: new Set(selection);
	const result = { ...detectors };
	for (const stack of ECOSYSTEM_STACKS) {
		result[stack] = selected.has(stack);
	}
	// Airflow is a Python sub-detector, not a separately selectable stack.
	result.airflow = result.python;
	return result;
}
